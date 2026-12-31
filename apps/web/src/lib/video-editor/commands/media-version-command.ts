/** `media.useVersion`: keeps every cut when a recording was worked on in another program. */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { resolveProjectMediaRef } from '../media/resolve-media-ref';
import { playMediaVersion, type MediaVersionResult } from '../timeline/actions/media-version';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { transcriptionService } from '../transcript/transcription-service.svelte';
import { commandFailure, defineEditorCommand } from './types';

/** Programs pad or trim the end of a file a little. More than this moves every word. */
const LENGTH_SLACK_SECONDS = 0.5;

const REFUSED = {
	unused: 'No clip on this timeline plays that recording.',
	locked: 'A clip of that recording is on a locked track.',
	'camera-group': 'That recording is in a camera group, which keeps its own files.',
	silent: 'That recording has no sound to replace.'
} satisfies Record<Extract<MediaVersionResult, { ok: false }>['reason'], string>;

export const useMediaVersionCommand = defineEditorCommand({
	id: 'media.useVersion',
	label: m.video_editor_clip_replace_media,
	palette: false,
	scope: 'timeline',
	description:
		'Play another version of a recording in every clip that uses it, at the same moments: a file cleaned, graded or repaired in any program such as ffmpeg. A sound file replaces only the sound. Cuts, words and looks stay. Import the version first; it must run as long.',
	keywords: ['ffmpeg', 'external', 'cleaned audio', 'processed', 'denoised', 'swap', 'round trip'],
	args: z.object({
		media: z.string().min(1).describe('The recording in use: file name, folder path or media id'),
		version: z.string().min(1).describe('The other version of it, already imported')
	}),
	run: async (_ctx, args) => {
		const current = resolveProjectMediaRef(args.media);
		if (!current.media) return commandFailure('missing', current.problem);
		const next = resolveProjectMediaRef(args.version);
		if (!next.media) return commandFailure('missing', next.problem);
		const longer = next.media.duration - current.media.duration;
		if (Math.abs(longer) > LENGTH_SLACK_SECONDS)
			return commandFailure(
				'length',
				`${next.media.fileName} runs ${Math.abs(longer).toFixed(1)} s ${longer > 0 ? 'longer' : 'shorter'} than ${current.media.fileName}. Cuts only fit a version of the same length.`
			);
		// The words come first, so that nothing reads the new file as a recording without any.
		await transcriptionService.shareTranscript(current.media.id, next.media.id);
		const result = playMediaVersion(current.media.id, next.media);
		if (!result.ok) return commandFailure(result.reason, REFUSED[result.reason]);
		const enhanced = result.itemIds.some(
			(id) => timelineStore.itemById.get(id)?.audioEnhanceVoice !== undefined
		);
		return {
			ok: true,
			changed: true,
			clips: result.itemIds.length,
			...(enhanced && {
				next_step:
					'Enhance voice is still on for these clips. If this file is cleaned already, turn it off with audio.enhanceVoice {scope: "timeline", enabled: false}.'
			})
		};
	}
});
