/*
 * Quick trim commands: keep or remove a range of the one source, and leave
 * Quick trim for the full editor. The Quick trim panel, the source monitor and
 * agents all run these.
 */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { editorSession } from '../editor.svelte';
import {
	addRange,
	formatRangeTime,
	isWholeSource,
	keptRanges,
	quickTrimMedia,
	setKeptRanges,
	snapRangeToCleanCuts,
	subtractRange,
	type SourceRange
} from '../timeline/actions/quick-trim';
import { editorCommands } from './registry';
import { commandFailure, defineEditorCommand, type EditorCommandContext } from './types';

const range = z.object({
	start: z.number().nonnegative().describe('Range start in source seconds'),
	end: z.number().positive().describe('Range end in source seconds')
});

function sourceAvailable(): true | string {
	return quickTrimMedia() !== undefined || m.video_editor_quick_trim_reason_no_source();
}

/** Marks from people land on clean cuts while "Snap cuts to keyframes" is on; agents cut exactly. */
async function snapped(
	ctx: EditorCommandContext,
	value: SourceRange,
	media: NonNullable<ReturnType<typeof quickTrimMedia>>
): Promise<SourceRange> {
	if (ctx.source === 'agent' || !editorSession.snapCutsToKeyframes) return value;
	return snapRangeToCleanCuts(media, value);
}

/** The result is short; keep all of it in view after each change. */
function showWholeResult(): void {
	void editorCommands.invoke('timeline.zoomToFit');
}

const keepRangeCommand = defineEditorCommand({
	id: 'quickTrim.keepRange',
	label: m.video_editor_quick_trim_add_keep,
	scope: 'timeline',
	description:
		'Keep a source range in Quick trim (start and end in source seconds). The first kept range replaces the whole file; later ranges merge in source order and ripple the output.',
	keywords: ['cut', 'keep', 'trim', 'selection', 'range', 'clip'],
	args: range,
	enabled: sourceAvailable,
	run: async (ctx, args) => {
		const media = quickTrimMedia()!;
		const next = await snapped(ctx, args, media);
		const current = keptRanges(media.id);
		const ranges = isWholeSource(current, media.duration)
			? [next]
			: addRange(current, next, media.duration);
		if (!setKeptRanges(media, ranges))
			return commandFailure('rejected', m.video_editor_quick_trim_reason_too_short());
		showWholeResult();
		return {
			ok: true,
			changed: true,
			undoable: true,
			notice: m.video_editor_quick_trim_kept({
				start: formatRangeTime(next.start),
				end: formatRangeTime(next.end)
			})
		};
	}
});

const removeRangeCommand = defineEditorCommand({
	id: 'quickTrim.removeRange',
	label: m.video_editor_quick_trim_add_remove,
	scope: 'timeline',
	description:
		'Remove a source range (start and end in source seconds) from Quick trim kept ranges and close the gap. Fails if nothing would remain.',
	keywords: ['cut', 'delete', 'trim', 'ripple', 'remove', 'range'],
	args: range,
	enabled: sourceAvailable,
	run: async (ctx, args) => {
		const media = quickTrimMedia()!;
		const next = await snapped(ctx, args, media);
		const ranges = subtractRange(keptRanges(media.id), next, media.duration);
		if (ranges.length === 0)
			return commandFailure('rejected', m.video_editor_quick_trim_reason_keep_one(), {
				tone: 'info'
			});
		if (!setKeptRanges(media, ranges))
			return commandFailure('rejected', m.video_editor_quick_trim_reason_too_short());
		showWholeResult();
		return {
			ok: true,
			changed: true,
			undoable: true,
			notice: m.video_editor_quick_trim_removed({
				start: formatRangeTime(next.start),
				end: formatRangeTime(next.end)
			})
		};
	}
});

const exitCommand = defineEditorCommand({
	id: 'quickTrim.exit',
	agent: false,
	label: m.video_editor_quick_trim_open_full,
	scope: 'global',
	enabled: () => editorSession.quickTrim || m.video_editor_command_reason_unavailable(),
	run: () => {
		editorSession.setQuickTrim(false);
		return { ok: true };
	}
});

export const quickTrimCommands = [keepRangeCommand, removeRangeCommand, exitCommand];
