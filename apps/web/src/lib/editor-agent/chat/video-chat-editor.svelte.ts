/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Operation results are the open JSON records of the MCP contract. */
import { m } from '#lib/paraglide/messages.js';
import { EditorAgentOperationError, type EditorAgentConnection } from '../browser-relay';
import { agentCommandEntries } from '../command-catalog';
import { createExportableSequences } from '#lib/video-editor/export/exportable-sequences.ts';
import { renderTimelineFrame } from '#lib/video-editor/media/render-export.ts';
import { editorSession } from '#lib/video-editor/editor.svelte.ts';
import { editorSelection } from '#lib/video-editor/editor-selection.svelte.ts';
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
import { commandHistory } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
import { captureSnapshot } from '#lib/video-editor/timeline/commands/snapshot.svelte.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import type { TimelineItem } from '#lib/video-editor/project/types.ts';
import { actionsOf, touchedIDs } from './call-targets';
import { commandsForSelection, listedCommands, type ChatCommand } from './listed-commands';
import type { ChatEdit, ChatEditor, ChatPlace, ChatSelection } from './types';
import type { ChatSelectionKind } from './listed-commands';

const PICTURE_WIDTH = 640;
const LISTED_CLIPS = 200;
const LISTED_MEDIA = 30;

function clock(frame: number): string {
	const seconds = Math.floor(frame / timelineStore.fps);
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function kindOf(item: TimelineItem | undefined): ChatSelectionKind | undefined {
	switch (item?.type) {
		case 'text':
		case 'subtitle':
			return 'text';
		case 'image':
		case 'lottie':
			return 'picture';
		case 'video':
		case 'composition':
			return 'video';
		case 'audio':
		case 'shape':
			return item.type;
		default:
			return undefined;
	}
}

function selection(): ChatSelection | null {
	const items = editorSelection.ids.flatMap((id) => timelineStore.itemById.get(id) ?? []);
	const [first] = items;
	if (first) {
		const words = first.type === 'text' ? (first.text ?? first.label) : first.label;
		return {
			key: items.map((item) => item.id).join(),
			label: items.length > 1 ? m.video_editor_items_selected({ count: items.length }) : words,
			kind: kindOf(first)
		};
	}
	const { inPoint, outPoint } = timelineStore;
	if (inPoint === null || outPoint === null || inPoint === undefined || outPoint === undefined)
		return null;
	return {
		key: `${inPoint}-${outPoint}`,
		label: m.editor_chat_range({ start: clock(inPoint), end: clock(outPoint) })
	};
}

function commands(): ChatCommand[] {
	return agentCommandEntries().map(({ id, label, description, exclusive, args_schema }) => ({
		id,
		about: description ?? label,
		exclusive,
		args: args_schema
	}));
}

/** Footage on the timeline in seconds of source, so speed and splits do not count as a loss. */
function footage(): number {
	const seconds = (type: 'video' | 'audio') =>
		timelineStore.items
			.filter((item) => item.type === type)
			.reduce(
				(sum, item) => sum + (item.durationInFrames * (item.speed ?? 1)) / timelineStore.fps,
				0
			);
	return seconds('video') || seconds('audio');
}

/** Finds the steps in the editor's history that a request made. */
function madeBy(edits: readonly ChatEdit[]) {
	const ids = new Set(edits.map((edit) => edit.requestID));
	return (entry: (typeof commandHistory.undoStack)[number] | undefined) =>
		ids.has(String(entry?.command.payload?.agentRequest));
}

export function createVideoChatEditor(options: {
	projectID: string;
	handle: EditorAgentConnection['handle'];
	importFiles: (files: readonly File[]) => Promise<string[]>;
}): ChatEditor {
	const { projectID, handle } = options;

	const run: ChatEditor['run'] = (request) =>
		handle({
			id: request.id,
			operation: request.operation,
			arguments: { ...request.arguments, project_id: projectID },
			status: 'running'
		});

	return {
		kind: 'video',
		projectID,
		selection,
		commands: async () => listedCommands('video', commands()),
		async facts(selected) {
			const timeline = await run({
				id: crypto.randomUUID(),
				operation: 'timeline_inspect',
				arguments: { compact: true, limit: LISTED_CLIPS }
			});
			const { fps, currentFrame, items } = timelineStore;
			const chosen = selected ? selection() : null;
			const placed = new Set(items.map((item) => item.mediaId));
			const spare = mediaPool.mediaList.filter((media) => !placed.has(media.id));
			const list = (key: 'tracks' | 'items') =>
				Array.isArray(timeline[key]) ? timeline[key].join('\n') : '';
			const fonts = new Set(
				items
					.filter((item) => item.type === 'text')
					.map((item) => [item.fontFamily, item.fontSize, item.color].filter(Boolean).join(' '))
			);
			return [
				`"${editorSession.project?.name ?? ''}" ${sequenceStore.activeWidth}x${sequenceStore.activeHeight}, ${fps} fps, ${sequenceStore.activeDurationInFrames} frames (${clock(sequenceStore.activeDurationInFrames)})`,
				`Playhead: frame ${currentFrame} (${clock(currentFrame)})`,
				chosen
					? `Selected: ${chosen.label}${editorSelection.ids.length ? ` (${editorSelection.ids.join(', ')})` : `, frames ${timelineStore.inPoint}-${timelineStore.outPoint}`}`
					: 'Nothing is selected',
				`Tracks, top first:\n${list('tracks')}`,
				`Clips, as ${String(timeline.format)}:\n${list('items') || 'none'}`,
				Number(timeline.item_count) > LISTED_CLIPS
					? `${Number(timeline.item_count) - LISTED_CLIPS} more clips. Read them with timeline_inspect.`
					: '',
				fonts.size ? `Text looks used: ${[...fonts].slice(0, 5).join('; ')}` : '',
				spare.length
					? `In the project but not on the timeline: ${spare
							.slice(0, LISTED_MEDIA)
							.map((media) => `${media.fileName} (media ${media.id})`)
							.join(', ')}${spare.length > LISTED_MEDIA ? ' and more, see media_library' : ''}`
					: '',
				chosen?.kind
					? `Commands that fit the selection:\n${commandsForSelection('video', chosen.kind, commands())}`
					: ''
			]
				.filter(Boolean)
				.join('\n');
		},
		run,
		place(request, result) {
			const item = touchedIDs(request, result).find((id) => timelineStore.itemById.has(id));
			const clip = item ? timelineStore.itemById.get(item) : undefined;
			if (!clip) return { frame: timelineStore.currentFrame };
			// A transition shows at the cut, anything else inside the clip.
			const atCut = actionsOf(request).every(({ kind }) => kind.startsWith('transition'));
			const offset = atCut ? clip.durationInFrames - 1 : Math.floor(clip.durationInFrames / 2);
			return { item, frame: clip.from + offset };
		},
		reveal(place: ChatPlace) {
			if (place.item && timelineStore.itemById.has(place.item))
				editorSelection.selectItem(place.item);
			const last = Math.max(0, sequenceStore.activeDurationInFrames - 1);
			if (place.frame !== undefined) editorSession.clock.seek(Math.min(place.frame, last));
		},
		capture() {
			const activeID = sequenceStore.activeSequenceId;
			const sequence = editorSession.project
				? createExportableSequences(
						$state.snapshot(editorSession.project),
						captureSnapshot(),
						activeID
					).find((entry) => entry.id === activeID)
				: undefined;
			return async (place) => {
				if (!sequence || sequence.durationInFrames < 1)
					throw new EditorAgentOperationError('render_unavailable', 'There is nothing to draw');
				const { width, height } = sequence.project.metadata;
				const drawn = Math.min(PICTURE_WIDTH, width);
				return renderTimelineFrame(
					sequence.project,
					Math.min(place?.frame ?? 0, sequence.durationInFrames - 1),
					{
						width: drawn,
						height: Math.max(1, Math.round((drawn * height) / width)),
						burnSubtitles: true,
						mimeType: 'image/jpeg',
						quality: 0.78
					}
				);
			};
		},
		measure() {
			const total = footage();
			return () => {
				const left = footage();
				return total > 0 && left < total / 2
					? { kind: 'time', removedSeconds: total - left, totalSeconds: total }
					: null;
			};
		},
		async undo(edits) {
			const mine = madeBy(edits);
			if (!mine(commandHistory.undoStack.at(-1))) {
				if (commandHistory.undoStack.some(mine)) return 'changed';
				return commandHistory.redoStack.some(mine) ? 'already' : 'gone';
			}
			while (mine(commandHistory.undoStack.at(-1))) commandHistory.undo();
			editorSession.scheduleAutosave();
			return commandHistory.undoStack.some(mine) ? 'changed' : 'undone';
		},
		async standing(edits) {
			const mine = madeBy(edits);
			if (commandHistory.undoStack.some(mine)) return 'applied';
			return commandHistory.redoStack.some(mine) ? 'undone' : 'gone';
		},
		async attach(file) {
			const [id] = await options.importFiles([file]);
			if (!id) throw new Error('The file was not imported');
			return { id, name: mediaPool.get(id)?.fileName ?? file.name };
		}
	};
}
