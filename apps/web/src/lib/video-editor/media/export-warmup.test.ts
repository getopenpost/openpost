import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RenderExportWorkerRequest } from './render-export-worker.types';
import { ExportWorkerWarmPool, type WarmWorkerPort } from './export-warmup';

class FakeWarmWorker extends EventTarget implements WarmWorkerPort {
	readonly messages: RenderExportWorkerRequest[] = [];
	terminated = false;

	postMessage(message: RenderExportWorkerRequest): void {
		this.messages.push(message);
	}

	terminate(): void {
		this.terminated = true;
	}
}

describe('ExportWorkerWarmPool', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('spawns capped workers, sends warmup messages with fonts, and hands them out FIFO', () => {
		const created: FakeWarmWorker[] = [];
		const fonts = [{ family: 'Inter', source: 'url(https://x/inter.woff2)', descriptors: {} }];
		const pool = new ExportWorkerWarmPool({
			createWorker: () => {
				const w = new FakeWarmWorker();
				created.push(w);
				return w;
			},
			readFonts: () => fonts,
			idleTtlMs: 30_000
		});

		pool.warm(3);
		expect(pool.size).toBe(3);
		expect(created).toHaveLength(3);
		for (const w of created) {
			expect(w.messages).toEqual([{ type: 'warmup', fonts }]);
		}

		// Calling warm again with the same target does not spawn extra workers.
		pool.warm(3);
		expect(created).toHaveLength(3);

		const first = pool.acquire();
		expect(first).toBe(created[0]);
		expect(pool.size).toBe(2);

		// Crashes while idle drop and terminate only the broken worker.
		created[1]!.dispatchEvent(new Event('error'));
		expect(created[1]!.terminated).toBe(true);
		expect(pool.size).toBe(1);

		const last = pool.acquire();
		expect(last).toBe(created[2]);
		expect(pool.acquire()).toBeNull();
		pool.releaseAll();
	});

	it('reclaims idle warm workers automatically after the TTL expires', () => {
		vi.useFakeTimers();
		const created: FakeWarmWorker[] = [];
		const pool = new ExportWorkerWarmPool({
			createWorker: () => {
				const w = new FakeWarmWorker();
				created.push(w);
				return w;
			},
			readFonts: () => [],
			idleTtlMs: 5_000
		});

		pool.warm(2);
		expect(pool.size).toBe(2);
		vi.advanceTimersByTime(5_000);
		expect(pool.size).toBe(0);
		expect(created.every((w) => w.terminated)).toBe(true);
	});
});
