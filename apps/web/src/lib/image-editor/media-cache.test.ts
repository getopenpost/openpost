import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImageEditorMediaCache } from './media-cache';

describe('ImageEditorMediaCache', () => {
	const originalImage = globalThis.Image;
	const originalFetch = globalThis.fetch;
	const originalCreateObjectURL = URL.createObjectURL;
	const originalRevokeObjectURL = URL.revokeObjectURL;

	afterEach(() => {
		globalThis.Image = originalImage;
		globalThis.fetch = originalFetch;
		URL.createObjectURL = originalCreateObjectURL;
		URL.revokeObjectURL = originalRevokeObjectURL;
		vi.restoreAllMocks();
	});

	function installFakeImages(dimensions: Record<string, { w: number; h: number }>) {
		let decodeCount = 0;
		class FakeImage {
			decoding = '';
			naturalWidth = 0;
			naturalHeight = 0;
			width = 0;
			height = 0;
			onload: (() => void) | null = null;
			onerror: (() => void) | null = null;
			private _src = '';
			get src() {
				return this._src;
			}
			set src(value: string) {
				this._src = value;
				const size = dimensions[value] ?? { w: 100, h: 100 };
				this.naturalWidth = this.width = size.w;
				this.naturalHeight = this.height = size.h;
			}
			async decode() {
				decodeCount += 1;
				await Promise.resolve();
			}
		}
		// SAFETY: test stub implementing the Image fields used by ImageEditorMediaCache.
		globalThis.Image = FakeImage as unknown as typeof Image;
		return () => decodeCount;
	}

	it('caches decoded blob URLs without fetching and deduplicates concurrent loads', async () => {
		const getDecodeCount = installFakeImages({
			'blob:local-1': { w: 512, h: 512 }
		});
		const fetchSpy = vi.fn();
		globalThis.fetch = fetchSpy as unknown as typeof fetch;

		const cache = new ImageEditorMediaCache(10_000_000, 16);
		const [a, b, c] = await Promise.all([
			cache.load('blob:local-1'),
			cache.load('blob:local-1'),
			cache.load('blob:local-1')
		]);
		expect(a).toBe(b);
		expect(b).toBe(c);
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(getDecodeCount()).toBe(1);

		const d = await cache.load('blob:local-1');
		expect(d).toBe(a);
		expect(getDecodeCount()).toBe(1);
		expect(cache.stats()).toMatchObject({
			hits: 1,
			misses: 1,
			inFlightDedupes: 2,
			entries: 1,
			totalPixels: 512 * 512
		});
	});

	it('evicts least-recently-used entries when pixel budget is exceeded and revokes owned object URLs', async () => {
		let urlCounter = 0;
		const revoked: string[] = [];
		const created: string[] = [];
		URL.createObjectURL = () => {
			const next = `blob:owned-${++urlCounter}`;
			created.push(next);
			return next;
		};
		URL.revokeObjectURL = (url: string) => {
			revoked.push(url);
		};
		installFakeImages({
			'blob:owned-1': { w: 1000, h: 1000 },
			'blob:owned-2': { w: 1000, h: 1000 },
			'blob:owned-3': { w: 1000, h: 1000 }
		});
		globalThis.fetch = vi.fn(async () => ({
			ok: true,
			blob: async () => new Blob(['img'])
		})) as unknown as typeof fetch;

		// Budget holds 2 images (2M pixels).
		const cache = new ImageEditorMediaCache(2_000_000, 10);
		await cache.load('/media/1');
		await cache.load('/media/2');
		// Refresh /media/1 so /media/2 becomes least recently used.
		await cache.load('/media/1');
		await cache.load('/media/3');

		expect(revoked).toEqual(['blob:owned-2']);
		expect(cache.stats()).toMatchObject({
			entries: 2,
			evictions: 1,
			totalPixels: 2_000_000
		});

		cache.evict('/media/1');
		expect(revoked).toEqual(['blob:owned-2', 'blob:owned-1']);
		expect(cache.stats().entries).toBe(1);
	});
});
