import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { getOpfsCacheDirectory } from '#lib/video-editor/media/opfs-cache.ts';
import { storageMaintenance } from '#lib/video-editor/settings/storage-maintenance.ts';
import {
	clearAgentAnalysisCache,
	createAnalysisTool,
	MAX_OPFS_ANALYSIS_FILES_PER_MEDIA
} from './analysis-jobs';
import { startEditorExport, waitForEditorExportStatus } from './export-jobs';

async function listOpfsFiles(mediaId: string): Promise<string[]> {
	const dir = await getOpfsCacheDirectory('agent-analysis', mediaId, false);
	if (!dir) return [];
	// SAFETY: Chromium FileSystemDirectoryHandle implements entries().
	const iter = (
		dir as FileSystemDirectoryHandle & {
			entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
		}
	).entries?.();
	if (!iter) return [];
	const names: string[] = [];
	for await (const [name, handle] of iter) {
		if (handle.kind === 'file') names.push(name);
	}
	return names;
}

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
	const mediaIds: string[] = [];

	afterEach(async () => {
		for (const id of mediaIds.splice(0)) {
			await clearAgentAnalysisCache(id);
		}
	});

	it('persists completed analysis results under mediaId in OPFS across reloads and clears on maintenance', async () => {
		const toolName = `test_tool_${crypto.randomUUID().slice(0, 8)}`;
		const media = fakeMedia(`media-${crypto.randomUUID().slice(0, 8)}`);
		mediaIds.push(media.id);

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

		await vi.waitFor(async () => {
			expect((await listOpfsFiles(media.id)).length).toBe(1);
		});
		// Nothing is stored under the tool name directory anymore.
		expect(await getOpfsCacheDirectory('agent-analysis', toolName, false)).toBeNull();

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

		// Clearing project derived caches removes OPFS and in-memory analysis for this media.
		await storageMaintenance.clearProjectDerivedCaches([media]);
		expect(await listOpfsFiles(media.id)).toEqual([]);
		const afterClear = await reloadedTool(media, {});
		expect(afterClear).toMatchObject({ status: 'completed', value: 99 });
		expect(runReload).toHaveBeenCalledTimes(1);
	});

	it('bounds the number of OPFS analysis files stored per media', async () => {
		const toolName = `bound_tool_${crypto.randomUUID().slice(0, 8)}`;
		const media = fakeMedia(`bound-${crypto.randomUUID().slice(0, 8)}`);
		mediaIds.push(media.id);

		const tool = createAnalysisTool({
			name: toolName,
			label: 'Bound tool',
			run: async ({ startSeconds }) => ({ start: startSeconds ?? 0 }),
			record: (analysis) => ({ start: analysis.start })
		});

		const totalRanges = MAX_OPFS_ANALYSIS_FILES_PER_MEDIA + 4;
		for (let i = 0; i < totalRanges; i++) {
			await tool(media, { start_seconds: i, end_seconds: i + 1 });
			// Brief pause so writes + eviction settle in order.
			await new Promise((resolve) => setTimeout(resolve, 15));
		}

		await vi.waitFor(async () => {
			const files = await listOpfsFiles(media.id);
			expect(files.length).toBeGreaterThan(0);
			expect(files.length).toBeLessThanOrEqual(MAX_OPFS_ANALYSIS_FILES_PER_MEDIA);
		});
	});

	it('allows independent analysis tools to run concurrently without blocking each other', async () => {
		const nameA = `tool_a_${crypto.randomUUID().slice(0, 8)}`;
		const nameB = `tool_b_${crypto.randomUUID().slice(0, 8)}`;
		const media = fakeMedia(`conc-${crypto.randomUUID().slice(0, 8)}`);
		mediaIds.push(media.id);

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
		let finish!: (result: { file_name: string }) => void;
		const started = startEditorExport(
			'proj-1',
			'rev-1',
			() =>
				new Promise<{ file_name: string }>((resolve) => {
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
