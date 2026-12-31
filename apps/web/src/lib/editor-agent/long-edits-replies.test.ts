/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/require-safety-comment-for-type-assertion -- Tests inspect MCP JSON receipts and relay payloads directly. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { editorSession } from '#lib/video-editor/editor.svelte.ts';
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import { createDefaultTracks } from '#lib/video-editor/project/defaults.ts';
import type { Project } from '#lib/video-editor/project/types.ts';
import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
import { transitionsStore } from '#lib/video-editor/timeline/actions/transitions-store.svelte.ts';
import { commandHistory } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { editorCommands } from '#lib/video-editor/commands/registry.ts';
import { assemblyCommands } from '#lib/video-editor/commands/assembly-commands.ts';
import { checkTimelineCommand } from '#lib/video-editor/commands/check-commands.ts';
import { cutCommands } from '#lib/video-editor/commands/cut-commands.ts';
import { inspectorCommands } from '#lib/video-editor/commands/inspector-commands.ts';
import { placeTimelineCommand } from '#lib/video-editor/commands/place-commands.ts';
import { timelineCommands } from '#lib/video-editor/commands/timeline-commands.ts';
import { defineEditorCommand } from '#lib/video-editor/commands/types.ts';
import { createShellCommands } from '#lib/video-editor/commands/shell-commands.ts';
import type { EditorShell } from '#lib/video-editor/shell/editor-shell.svelte.ts';
import { transcriptionService } from '#lib/video-editor/transcript/transcription-service.svelte.ts';
import type { SourceTranscript } from '#lib/video-editor/workspace-fs/source-transcripts.ts';
import { z } from 'zod';
import { connectEditorAgent, editorCanonicalJSON, type EditorAgentRequest } from './browser-relay';
import { withShortIDs } from './short-ids.svelte';
import { handleVideoAgentRequest } from './video-executor.svelte';

const FPS = 30;
const MAX_COMPACT_REPLY_BYTES = 4096;

const RAW_MEDIA: MediaMetadata = {
	id: 'raw-long',
	fileName: 'raw1.mp4',
	storageType: 'handle',
	fileSize: 4_000_000_000,
	mimeType: 'video/mp4',
	duration: 10_000,
	width: 1920,
	height: 1080,
	fps: FPS,
	codec: 'avc',
	bitrate: 0,
	hasAudio: true,
	tags: []
};
const GFX_MEDIA: MediaMetadata = {
	id: 'gfx-long',
	fileName: 'overlay.png',
	storageType: 'handle',
	fileSize: 10_000,
	mimeType: 'image/png',
	duration: 0,
	width: 1920,
	height: 1080,
	fps: 0,
	codec: '',
	bitrate: 0,
	hasAudio: false,
	tags: ['image']
};

function makeProject(id: string): Project {
	const now = Date.now();
	return {
		id,
		name: 'Two-Hour Edit',
		description: '',
		createdAt: now,
		updatedAt: now,
		duration: 0,
		metadata: { width: 1920, height: 1080, fps: FPS, backgroundColor: '#000000' }
	};
}

let unregister: Array<() => void> = [];

function ask(operation: string, args: Record<string, unknown> = {}) {
	return withShortIDs(
		{
			id: crypto.randomUUID(),
			operation,
			status: 'running',
			arguments: { project_id: editorSession.project!.id, ...args }
		},
		handleVideoAgentRequest
	);
}

function edit(actions: Record<string, unknown>[]) {
	return ask('video_edit', { actions });
}

beforeEach(() => {
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	transitionsStore.setAll([]);
	mediaPool.clear();
	commandHistory.clearHistory();
	editorSession.project = makeProject(`proj-${crypto.randomUUID().slice(0, 8)}`);
	editorSession.loading = false;
	editorSession.saving = false;
	editorSession.saveError = '';
	editorSession.projectDirty = false;
	sequenceStore.load(
		{ tracks: createDefaultTracks(), items: [] },
		{ width: 1920, height: 1080, fps: FPS }
	);
	mediaPool.loadAll([RAW_MEDIA, GFX_MEDIA]);
	// oxlint-disable-next-line anti-slop/no-chained-type-assertions, anti-slop/require-safety-comment-for-type-assertion -- The shell is a large class; these are the fields its commands read here.
	const fakeShell = {
		env: { project: editorSession.project, cloudStorage: false, workspaceId: undefined },
		layout: { quickTrim: false, theaterActive: false, theaterMode: false },
		dialogs: { modalOpen: false },
		tasks: {},
		imports: {},
		parentSequenceIds: [],
		save: vi.fn()
	} as unknown as EditorShell;
	unregister = [
		editorCommands.register([
			...timelineCommands,
			...cutCommands,
			...assemblyCommands,
			...inspectorCommands,
			placeTimelineCommand,
			checkTimelineCommand,
			...createShellCommands(fakeShell)
		])
	];
});

afterEach(() => {
	for (const off of unregister.splice(0)) off();
	vi.restoreAllMocks();
	editorSession.project = null;
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	transitionsStore.setAll([]);
	mediaPool.clear();
	commandHistory.clearHistory();
});

describe('long-edits MCP replies and controls', () => {
	it('keeps replies under 4 KB on a 2,500-clip + 350-overlay edit', async () => {
		const segments = Array.from({ length: 2500 }, (_, i) => ({
			media: 'raw1.mp4',
			in: i * 3 + 0.5,
			seconds: 2.5,
			sound: 1
		}));
		const assembleReply = await edit([
			{ kind: 'timeline.assemble', args: { mode: 'new', segments } }
		]);
		expect(Buffer.byteLength(JSON.stringify(assembleReply), 'utf8')).toBeLessThan(
			MAX_COMPACT_REPLY_BYTES
		);
		expect(assembleReply.saved).toBe(false);
		expect((assembleReply.results as Record<string, unknown>[])[0]).toMatchObject({
			segmentCount: 2500
		});

		const overlays = Array.from({ length: 350 }, (_, i) => ({
			media: 'overlay.png',
			at: i * 17 + 1,
			seconds: 3,
			track: 'V2',
			name: `G${i + 1}`
		}));
		const placeReply = await edit([
			{ kind: 'timeline.place', args: { overlap: 'above', entries: overlays } }
		]);
		expect(Buffer.byteLength(JSON.stringify(placeReply), 'utf8')).toBeLessThan(
			MAX_COMPACT_REPLY_BYTES
		);
		expect((placeReply.results as Record<string, unknown>[])[0]).toMatchObject({
			count: 350
		});

		const v1 = timelineStore.items
			.filter((item) => item.mediaId === RAW_MEDIA.id)
			.toSorted((a, b) => a.from - b.from);
		const target = v1[10]!;

		// clip.rippleDelete shifts ~2,840 clips, reply must summarize shifted and avoid duplicate lists.
		const rippleReply = await edit([{ kind: 'clip.rippleDelete', args: { itemIds: [target.id] } }]);
		const rippleJson = JSON.stringify(rippleReply);
		expect(Buffer.byteLength(rippleJson, 'utf8')).toBeLessThan(MAX_COMPACT_REPLY_BYTES);
		const rippleRes = (rippleReply.results as Record<string, unknown>[])[0]!;
		expect(rippleRes.shifted).toBeUndefined();
		expect(Number(rippleRes.shiftedCount)).toBeGreaterThan(2400);
		expect(Array.isArray(rippleRes.shiftedSample)).toBe(true);
		expect((rippleReply.changed_ids as string[]).length).toBeLessThanOrEqual(12);

		// clip.trim (ripple: true) shifts thousands of clips, stays under 4 KB.
		const target2 = timelineStore.items.find(
			(item) => item.mediaId === RAW_MEDIA.id && item.from === 750
		)!;
		const trimReply = await edit([
			{
				kind: 'clip.trim',
				args: {
					itemId: target2.id,
					edge: 'end',
					frame: target2.from + target2.durationInFrames - 10,
					ripple: true
				}
			}
		]);
		expect(Buffer.byteLength(JSON.stringify(trimReply), 'utf8')).toBeLessThan(
			MAX_COMPACT_REPLY_BYTES
		);

		// range.extract removing ~50 clips stays under 4 KB.
		const extractReply = await edit([
			{ kind: 'range.extract', args: { startFrame: 1500, endFrame: 5250 } }
		]);
		expect(Buffer.byteLength(JSON.stringify(extractReply), 'utf8')).toBeLessThan(
			MAX_COMPACT_REPLY_BYTES
		);

		// audio.enhanceVoice and audio.setVolume on 2,000+ clips stay under 4 KB.
		const rawIds = timelineStore.items
			.filter((item) => item.mediaId === RAW_MEDIA.id)
			.map((item) => item.id);
		const enhanceReply = await edit([
			{
				kind: 'audio.enhanceVoice',
				args: { itemIds: rawIds, enabled: true }
			}
		]);
		expect(Buffer.byteLength(JSON.stringify(enhanceReply), 'utf8')).toBeLessThan(
			MAX_COMPACT_REPLY_BYTES
		);
		expect(Number((enhanceReply.results as Record<string, unknown>[])[0]?.clips)).toBeGreaterThan(
			2000
		);

		const disabledReply = await edit([
			{
				kind: 'clip.setEnabled',
				args: { itemIds: rawIds, enabled: false }
			}
		]);
		expect(Buffer.byteLength(JSON.stringify(disabledReply), 'utf8')).toBeLessThan(
			MAX_COMPACT_REPLY_BYTES
		);
		expect(
			Number((disabledReply.results as Record<string, unknown>[])[0]?.itemCount)
		).toBeGreaterThan(2000);
		await edit([{ kind: 'clip.setEnabled', args: { itemIds: rawIds, enabled: true } }]);

		// timeline.check pages findings by default (<= 4 KB even with hundreds of findings) and reports counts_by_check.
		const checkReply = await edit([
			{
				kind: 'timeline.check',
				args: { checks: ['short_clips', 'gaps'], limits: { min_clip_frames: 100 } }
			}
		]);
		expect(Buffer.byteLength(JSON.stringify(checkReply), 'utf8')).toBeLessThan(
			MAX_COMPACT_REPLY_BYTES
		);
		const checkRes = (checkReply.results as Record<string, unknown>[])[0]!;
		expect(checkRes.offset).toBe(0);
		expect(checkRes.has_more).toBe(true);
		expect(checkRes.next_offset).toBe(7);
		expect((checkRes.findings as unknown[]).length).toBe(7);
		expect(Number(checkRes.count)).toBeGreaterThan(2000);
	});

	it('saves explicitly via project.save and reports saved: true', async () => {
		const saveSpy = vi.spyOn(editorSession, 'saveNow').mockImplementation(async () => {
			timelineStore._clearDirty();
			editorSession.projectDirty = false;
			editorSession.saving = false;
			editorSession.saveError = '';
		});
		await edit([
			{
				kind: 'timeline.assemble',
				args: { mode: 'new', segments: [{ media: 'raw1.mp4', in: 0, seconds: 5 }] }
			}
		]);
		expect(timelineStore.isDirty).toBe(true);

		const savedReply = await edit([{ kind: 'project.save', args: {} }]);
		expect(saveSpy).toHaveBeenCalledTimes(1);
		expect(savedReply.saved).toBe(true);
		expect((savedReply.results as Record<string, unknown>[])[0]).toMatchObject({
			saved: true,
			save_state: 'saved'
		});
	});

	it('supports compact word-level timing lookups in transcript_inspect via words', async () => {
		await edit([
			{
				kind: 'timeline.assemble',
				args: { mode: 'new', segments: [{ media: 'raw1.mp4', in: 0, seconds: 10 }] }
			}
		]);
		const sourceTranscript: SourceTranscript = {
			schemaVersion: 1,
			mediaId: RAW_MEDIA.id,
			sourceFileSize: RAW_MEDIA.fileSize,
			model: 'parakeet-tdt-v3',
			resolvedModel: 'parakeet-tdt-v3',
			language: 'pt',
			quantization: 'q8',
			words: [
				{ text: 'Ora', startSeconds: 1.0, endSeconds: 1.3 },
				{ text: 'boas', startSeconds: 1.4, endSeconds: 1.8 },
				{ text: 'hoje', startSeconds: 2.0, endSeconds: 2.4 },
				{ text: 'vamos', startSeconds: 2.5, endSeconds: 2.9 },
				{ text: 'falar', startSeconds: 3.0, endSeconds: 3.5 },
				{ text: 'sobre', startSeconds: 3.6, endSeconds: 4.0 }
			],
			createdAt: 1,
			updatedAt: 1
		};
		vi.spyOn(transcriptionService, 'hydrateSourceTranscript').mockResolvedValue(sourceTranscript);
		vi.spyOn(transcriptionService, 'storedTranscript').mockReturnValue(sourceTranscript);

		const reply = await ask('transcript_inspect', { words: '2-4, 6' });
		expect(Buffer.byteLength(JSON.stringify(reply), 'utf8')).toBeLessThan(500);
		expect(reply).toMatchObject({
			word_count: 4,
			start_seconds: 1.4,
			end_seconds: 4,
			words: ['2:boas 1.4-1.8', '3:hoje 2-2.4', '4:vamos 2.5-2.9', '6:sobre 3.6-4']
		});
	});

	it('reports running_jobs during an async command and recent_jobs after completion in editor_context', async () => {
		let release!: () => void;
		const blocker = new Promise<void>((resolve) => {
			release = resolve;
		});
		const off = editorCommands.register([
			defineEditorCommand({
				id: 'test.slowJob',
				label: () => 'Slow test job',
				scope: 'global',
				exclusive: true,
				description: 'Waits until released.',
				args: z.object({}),
				run: async () => {
					await blocker;
					return { ok: true as const, changed: false };
				}
			})
		]);
		unregister.push(off);

		const slowRequestId = crypto.randomUUID();
		const runningPromise = handleVideoAgentRequest({
			id: slowRequestId,
			operation: 'video_edit',
			status: 'running',
			arguments: {
				project_id: editorSession.project!.id,
				actions: [{ kind: 'test.slowJob', args: {} }]
			}
		});

		// Yield so the slow job reaches `await blocker`.
		await Promise.resolve();
		await Promise.resolve();

		const midContext = await ask('editor_context');
		const running = midContext.running_jobs as Array<Record<string, unknown>>;
		expect(running).toHaveLength(1);
		expect(running[0]).toMatchObject({
			request_id: slowRequestId,
			operation: 'video_edit',
			command: 'test.slowJob',
			status: 'running'
		});

		release();
		await runningPromise;

		const afterContext = await ask('editor_context');
		expect(afterContext.running_jobs).toBeUndefined();
		const recent = afterContext.recent_jobs as Array<Record<string, unknown>>;
		expect(recent[0]).toMatchObject({
			request_id: slowRequestId,
			command: 'test.slowJob',
			status: 'completed'
		});
	});

	it('answers read-only relay requests while a slow video_edit is still running', async () => {
		let releaseSlow!: () => void;
		const slowDone = new Promise<void>((resolve) => {
			releaseSlow = resolve;
		});
		const responses: Array<{ id: string; result: Record<string, unknown> }> = [];
		const queued: EditorAgentRequest[] = [
			{ id: 'req-slow', operation: 'video_edit', arguments: {}, status: 'leased' },
			{ id: 'req-ctx', operation: 'editor_context', arguments: {}, status: 'leased' },
			{ id: 'req-inspect', operation: 'timeline_inspect', arguments: {}, status: 'leased' }
		];
		let pollCount = 0;

		const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
			const url = String(input);
			if (url === '/api/v1/editor-agent/sessions' && init?.method === 'POST') {
				return new Response(JSON.stringify({ session: { id: 'sess-1' }, epoch: 'ep-1' }), {
					status: 200
				});
			}
			if (url.includes('/next?')) {
				const next = queued.shift() ?? null;
				pollCount++;
				if (!next) {
					// Hold idle poll until aborted.
					return new Promise<Response>((_resolve, reject) => {
						init?.signal?.addEventListener('abort', () =>
							reject(new DOMException('aborted', 'AbortError'))
						);
					});
				}
				return new Response(JSON.stringify({ request: next }), { status: 200 });
			}
			if (url.includes('/response')) {
				const body = JSON.parse(String(init?.body ?? '{}')) as { result: Record<string, unknown> };
				const idMatch = /\/requests\/([^/]+)\/response/.exec(url);
				responses.push({ id: idMatch?.[1] ?? '', result: body.result });
				return new Response(JSON.stringify({ ok: true }), { status: 200 });
			}
			return new Response(JSON.stringify({}), { status: 200 });
		});

		const disconnect = connectEditorAgent({
			workspaceID: 'ws-1',
			projectID: 'proj-1',
			kind: 'video',
			handle: async (req) => {
				if (req.operation === 'video_edit') {
					await slowDone;
					return { status: 'committed' };
				}
				return { ok: true, op: req.operation };
			}
		});

		try {
			// Wait until both read-only calls finish BEFORE req-slow is released!
			await vi.waitFor(() => {
				expect(responses.map((r) => r.id)).toContain('req-ctx');
				expect(responses.map((r) => r.id)).toContain('req-inspect');
			});
			expect(responses.map((r) => r.id)).not.toContain('req-slow');
			expect(pollCount).toBeGreaterThanOrEqual(3);

			releaseSlow();
			await vi.waitFor(() => {
				expect(responses.map((r) => r.id)).toContain('req-slow');
			});
		} finally {
			disconnect();
			fetchMock.mockRestore();
		}
	});

	it('editorCanonicalJSON matches key-sorted JSON.stringify byte-for-byte', () => {
		const sample = {
			z: 1,
			a: [undefined, 2, null, Number.NaN, { d: 'hi\n"q"', b: undefined, a: true }],
			m: { c: 0, b: new Date('2026-01-01T00:00:00.000Z'), a: [] }
		};
		const reference = JSON.stringify(sample, (_key, entry) =>
			entry instanceof Object && !Array.isArray(entry)
				? Object.fromEntries(
						Object.entries(entry).sort(([left], [right]) =>
							left < right ? -1 : left > right ? 1 : 0
						)
					)
				: entry
		);
		expect(editorCanonicalJSON(sample)).toBe(reference);
	});
});
