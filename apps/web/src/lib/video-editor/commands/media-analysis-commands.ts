/**
 * Editor command for ranking good moments across a source or folder using
 * locally available signals (speech, possible applause, movement, sharpness,
 * audio level, and burst-measured camera stability). Heavy analysis code is
 * dynamically imported inside `run` so editor first load stays lean.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { isAbortError, toUserMessage } from '#lib/errors.ts';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { editorSession } from '../editor.svelte';
import { mediaTaskId, mediaTasks } from '../media/media-tasks.svelte';
import { mediaPool } from '../media/pool.svelte';
import { captureSourceTranscriptStorage } from '../workspace-fs/source-transcripts';
import { useMediaVersionCommand } from './media-version-command';
import { commandFailure, defineEditorCommand } from './types';

const MAX_FILES = 200;

function resolveMediaTargets(args: {
	mediaId?: string;
	mediaIds?: string[];
	folder?: string;
}): MediaMetadata[] {
	if (args.mediaId) {
		const media = mediaPool.get(args.mediaId);
		return media ? [media] : [];
	}
	if (args.mediaIds && args.mediaIds.length > 0) {
		return [...new Set(args.mediaIds)]
			.map((id) => mediaPool.get(id))
			.filter((media): media is MediaMetadata => Boolean(media));
	}
	const folder = args.folder?.trim().replace(/^\/+|\/+$/g, '') || null;
	const all = mediaPool.order
		.map((id) => mediaPool.get(id))
		.filter((media): media is MediaMetadata =>
			Boolean(media && !media.tags.includes('font') && !media.mimeType.startsWith('image/'))
		);
	const filtered = folder
		? all.filter((media) => {
				const rel = (media.sourcePath ?? media.fileName).replace(/^\/+/, '');
				return rel === folder || rel.startsWith(`${folder}/`);
			})
		: all;
	return filtered.slice(0, MAX_FILES);
}

export const goodMomentsCommand = defineEditorCommand({
	id: 'media.goodMoments',
	label: m.video_editor_good_moments,
	scope: 'global',
	description:
		'Rank the best usable ranges across one mediaId, up to 200 mediaIds, or a folder using local signals (speech, possible applause, movement, sharpness, loudness, camera stability) with plain-word reasons. Read-only.',
	keywords: [
		'moments',
		'highlights',
		'best clips',
		'b-roll',
		'triage',
		'selects',
		'ranking',
		'folder'
	],
	exclusive: true,
	args: z.strictObject({
		mediaId: z.string().min(1).optional(),
		mediaIds: z.array(z.string().min(1)).min(1).max(MAX_FILES).optional(),
		folder: z.string().optional(),
		limit: z.number().int().min(1).max(50).optional(),
		minSeconds: z.number().finite().min(1).max(120).optional(),
		maxSeconds: z.number().finite().min(2).max(300).optional(),
		targetSeconds: z.number().finite().min(2).max(120).optional()
	}),
	enabled: () => mediaPool.order.length > 0 || m.video_editor_command_reason_unavailable(),
	run: async (_ctx, args) => {
		const targets = resolveMediaTargets(args);
		if (targets.length === 0) {
			return commandFailure('missing_source', 'No matching video or audio media found');
		}
		const controller = new AbortController();
		const scopeKey = args.mediaId ?? args.folder ?? `batch-${targets.length}`;
		const taskId = mediaTaskId('scene-analysis', `good-moments:${scopeKey}`);
		const revision = mediaTasks.start({
			id: taskId,
			kind: 'scene-analysis',
			mediaId: targets.length === 1 ? targets[0]!.id : undefined,
			label:
				targets.length === 1
					? targets[0]!.fileName
					: `${m.video_editor_good_moments()} (${targets.length})`,
			progress: null,
			onCancel: () => controller.abort()
		});
		try {
			const { findGoodMoments } = await import('../media/good-moments');
			const result = await findGoodMoments(targets, {
				limit: args.limit,
				minSeconds: args.minSeconds,
				maxSeconds: args.maxSeconds,
				targetSeconds: args.targetSeconds,
				storage: captureSourceTranscriptStorage(editorSession.storageWorkspaceId),
				signal: controller.signal
			});
			return {
				ok: true as const,
				changed: false,
				...result
			};
		} catch (error) {
			if (isAbortError(error)) return commandFailure('aborted', 'aborted', { silent: true });
			return commandFailure('failed', toUserMessage(error, 'Could not rank moments'));
		} finally {
			mediaTasks.finish(taskId, revision);
		}
	}
});

export const mediaAnalysisCommands = [goodMomentsCommand, useMediaVersionCommand];
