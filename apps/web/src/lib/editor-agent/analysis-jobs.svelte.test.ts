import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { getOpfsCacheDirectory } from '#lib/video-editor/media/opfs-cache.ts';
import { storageMaintenance } from '#lib/video-editor/settings/storage-maintenance.ts';
import {
	analysisJobKey,
	clearAgentAnalysisCache,
	createAnalysisTool,
	loadPersistedAnalysis,
	MAX_OPFS_ANALYSIS_FILES_PER_MEDIA,
	savePersistedAnalysis
} from './analysis-jobs';
import { startEditorExport, waitForEditorExportStatus } from './export-jobs';

/** Push unrelated entries past the in-memory cache cap so subsequent reads must hit OPFS. */
async function evictPersistedMemoryCache(): Promise<void> {
	const scratchMediaId = `memory-evict-${crypto.randomUUID().slice(0, 8)}`;
	for (let i = 0; i < 32; i++) {
		await savePersistedAnalysis('memory_evict', scratchMediaId, `evict-${i}`, { i });
	}
	await clearAgentAnalysisCache(scratchMediaId);
}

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

		// Simulate a page reload by clearing persistedMemoryCache while leaving media's OPFS files intact.
		await evictPersistedMemoryCache();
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
			const files = await listOpfsFiles(media.id);
			expect(files.length).toBe(Math.min(i + 1, MAX_OPFS_ANALYSIS_FILES_PER_MEDIA));
		}

		// Clear persistedMemoryCache without touching media's OPFS files so reads must hit disk.
		await evictPersistedMemoryCache();

		// Prove reads are served from OPFS rather than persistedMemoryCache: only the retained
		// OPFS files resolve, and evicted ranges miss on disk.
		const persistedAcrossRanges = await Promise.all(
			Array.from({ length: totalRanges }, (_, i) =>
				loadPersistedAnalysis<{ start: number }>(
					toolName,
					media.id,
					analysisJobKey(media, { start: i, end: i + 1 })
				)
			)
		);
		expect(persistedAcrossRanges.filter((entry) => entry !== null)).toHaveLength(
			MAX_OPFS_ANALYSIS_FILES_PER_MEDIA
		);

		// Reloaded tool reads the most recently written range from OPFS without rerunning analysis.
		const runReload = vi.fn(async () => ({ start: -1 }));
		const reloadedTool = createAnalysisTool({
			name: toolName,
			label: 'Bound tool',
			run: runReload,
			record: (analysis) => ({ start: analysis.start })
		});
		expect(
			await reloadedTool(media, { start_seconds: totalRanges - 1, end_seconds: totalRanges })
		).toMatchObject({ status: 'completed', start: totalRanges - 1 });
		expect(runReload).toHaveBeenCalledTimes(0);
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
		vi.useFakeTimers();
		try {
			const deferred = Promise.withResolvers<{ file_name: string }>();
			const started = startEditorExport('proj-1', 'rev-1', () => deferred.promise);

			let settled = false;
			const waitPromise = waitForEditorExportStatus('proj-1', started.export_id, 5_000).then(
				(result) => {
					settled = true;
					return result;
				}
			);
			await Promise.resolve();
			await Promise.resolve();
			expect(settled).toBe(false);
			expect(vi.getTimerCount()).toBe(1);

			// Resolving the export settles waitForEditorExportStatus immediately without advancing the wait timer.
			deferred.resolve({ file_name: 'out.mp4' });
			const status = await waitPromise;
			expect(status?.status).toBe('completed');
			expect(status?.result).toEqual({ file_name: 'out.mp4' });
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});
});
