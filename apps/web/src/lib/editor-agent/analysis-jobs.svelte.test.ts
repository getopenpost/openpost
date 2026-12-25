import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { removeOpfsEntry } from '#lib/video-editor/media/opfs-cache.ts';
import { createAnalysisTool } from './analysis-jobs';
import { startEditorExport, waitForEditorExportStatus } from './export-jobs';

function fakeMedia(id: string): MediaMetadata {
	const file = new File([new Uint8Array(64)], `${id}.mp4`, { type: 'video/mp4' });
	return {
		id,
		storageType: 'handle',
		// SAFETY: analysis jobs only read bytes through getFile.
		fileHandle: {
			kind: 'file',
			name: file.name,
			getFile: async () => file
		} as FileSystemFileHandle,
		fileName: file.name,
		fileSize: file.size,
		fileLastModified: 1_700_000_000_000,
		mimeType: 'video/mp4',
		duration: 30,
		width: 1280,
		height: 720,
		fps: 30,
		codec: 'avc',
		bitrate: 1000,
		tags: ['video']
	};
}

describe('agent analysis persistence and long-poll waiting', () => {
	const toolNames: string[] = [];

	afterEach(async () => {
		for (const name of toolNames.splice(0)) {
			await removeOpfsEntry('agent-analysis', name);
		}
	});

	it('persists completed analysis results in OPFS across reloads with zero re-runs', async () => {
		const toolName = `test_tool_${crypto.randomUUID().slice(0, 8)}`;
		toolNames.push(toolName);
		const media = fakeMedia(`media-${crypto.randomUUID().slice(0, 8)}`);

		const runCold = vi.fn(async () => ({ value: 42 }));
		const coldTool = createAnalysisTool({
			name: toolName,
			label: 'Test tool',
			run: runCold,
			record: (analysis) => ({ value: analysis.value })
		});

		const first = await coldTool(media, {});
		expect(first).toMatchObject({ status: 'completed', value: 42 });
		expect(runCold).toHaveBeenCalledTimes(1);

		// Allow best-effort OPFS write to settle.
		await new Promise((resolve) => setTimeout(resolve, 100));

		// Simulate page reload with a fresh tool instance (empty in-memory Map).
		const runReload = vi.fn(async () => ({ value: 99 }));
		const reloadedTool = createAnalysisTool({
			name: toolName,
			label: 'Test tool',
			run: runReload,
			record: (analysis) => ({ value: analysis.value })
		});

		const second = await reloadedTool(media, {});
		expect(second).toMatchObject({ status: 'completed', value: 42 });
		expect(runReload).toHaveBeenCalledTimes(0);
	});

	it('allows independent analysis tools to run concurrently without blocking each other', async () => {
		const nameA = `tool_a_${crypto.randomUUID().slice(0, 8)}`;
		const nameB = `tool_b_${crypto.randomUUID().slice(0, 8)}`;
		toolNames.push(nameA, nameB);
		const media = fakeMedia(`conc-${crypto.randomUUID().slice(0, 8)}`);

		let releaseA!: () => void;
		let aStarted = false;
		let bCompletedWhileARunning = false;

		const toolA = createAnalysisTool({
			name: nameA,
			label: 'Tool A',
			run: () =>
				new Promise<{ ok: true }>((resolve) => {
					aStarted = true;
					releaseA = () => resolve({ ok: true });
				}),
			record: () => ({ a: true })
		});
		const toolB = createAnalysisTool({
			name: nameB,
			label: 'Tool B',
			run: async () => {
				if (aStarted) bCompletedWhileARunning = true;
				return { ok: true };
			},
			record: () => ({ b: true })
		});

		const pendingA = toolA(media, {});
		await vi.waitFor(() => expect(aStarted).toBe(true));
		const resultB = await toolB(media, {});
		expect(resultB).toMatchObject({ status: 'completed', b: true });
		expect(bCompletedWhileARunning).toBe(true);
		releaseA();
		expect(await pendingA).toMatchObject({ status: 'completed', a: true });
	});

	it('resolves waitForEditorExportStatus as soon as the export settles', async () => {
		let finish!: (result: Record<string, unknown>) => void;
		const started = startEditorExport(
			'proj-1',
			'rev-1',
			() =>
				new Promise<Record<string, unknown>>((resolve) => {
					finish = resolve;
				})
		);
		setTimeout(() => finish({ file_name: 'out.mp4' }), 30);
		const t0 = performance.now();
		const status = await waitForEditorExportStatus('proj-1', started.export_id, 5_000);
		expect(status?.status).toBe('completed');
		expect(status?.result).toEqual({ file_name: 'out.mp4' });
		expect(performance.now() - t0).toBeLessThan(1_000);
	});
});
