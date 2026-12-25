/**
 * Editor command for ranking good moments across a source or folder using
 * locally available signals (speech, laughter, applause, movement, sharpness,
 * camera stability, and faces when a local detector exists).
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { isAbortError, toUserMessage } from '#lib/errors.ts';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { editorSession } from '../editor.svelte';
import { findGoodMoments } from '../media/good-moments';
import { mediaPool } from '../media/pool.svelte';
import { captureSourceTranscriptStorage } from '../workspace-fs/source-transcripts';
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
				const rel = (media.relativePath ?? media.fileName).replace(/^\/+/, '');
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
		'Rank the best usable ranges across one mediaId, up to 200 mediaIds, or a folder using existing local signals (transcript speech, detected laughter and applause, movement, sharpness, audio level, camera stability, and browser faces if available) with a plain-word reason for each moment. No new models, no uploads. Read-only.',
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
		try {
			const result = await findGoodMoments(targets, {
				limit: args.limit,
				minSeconds: args.minSeconds,
				maxSeconds: args.maxSeconds,
				targetSeconds: args.targetSeconds,
				storage: captureSourceTranscriptStorage(editorSession.storageWorkspaceId)
			});
			return {
				ok: true as const,
				changed: false,
				...result
			};
		} catch (error) {
			if (isAbortError(error)) return commandFailure('aborted', 'aborted', { silent: true });
			return commandFailure('failed', toUserMessage(error, 'Could not rank moments'));
		}
	}
});

export const mediaAnalysisCommands = [goodMomentsCommand];
