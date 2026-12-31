/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Operation results are the open JSON records of the MCP contract. */
import { m } from '#lib/paraglide/messages.js';
import { EditorAgentOperationError, type EditorAgentConnection } from '../browser-relay';
import { agentCommandEntries } from '../command-catalog';
import { createExportableSequences } from '#lib/video-editor/export/exportable-sequences.ts';
import { renderTimelineFrame } from '#lib/video-editor/media/render-export.ts';
import { editorSession } from '#lib/video-editor/editor.svelte.ts';
import { editorSelection } from '#lib/video-editor/editor-selection.svelte.ts';
import {
	inMedia,
	saveCurrentFrame,
	saveProjectMedia
} from '#lib/video-editor/media/generated-media.ts';
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import { resolveProjectMediaRef } from '#lib/video-editor/media/resolve-media-ref.ts';
import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
import { commandHistory } from '#lib/video-editor/timeline/commands/command-store.svelte.ts';
import { captureSnapshot } from '#lib/video-editor/timeline/commands/snapshot.svelte.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem } from '#lib/video-editor/project/types.ts';
import { actionsOf, touchedIDs } from './call-targets';
import { commandsForSelection, listedCommands, type ChatCommand } from './listed-commands';
import type { ChatEdit, ChatEditor, ChatPlace, ChatSelection } from './types';
import type { ChatSelectionKind } from './listed-commands';

const PICTURE_WIDTH = 640;
const LISTED_CLIPS = 200;
const LISTED_MEDIA = 30;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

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
	return agentCommandEntries().map(({ id, label, description, args_schema }) => ({
		id,
		about: description ?? label,
		args: args_schema
	}));
}

/** Footage on the timeline in seconds of source, so speed and splits do not count as a loss. */
function footage(type: 'video' | 'audio'): number {
	return timelineStore.items
		.filter((item) => item.type === type)
		.reduce(
			(sum, item) => sum + (item.durationInFrames * (item.speed ?? 1)) / timelineStore.fps,
			0
		);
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
	workspaceID: string;
	importFiles: (files: readonly File[]) => Promise<string[]>;
	/** Adds a file from Media to the project. Null when another project is open by then. */
	importMedia: (mediaID: string, signal: AbortSignal) => Promise<MediaMetadata | null>;
}): ChatEditor {
	const { projectID, workspaceID, handle } = options;
	const sent = new Map<string, Promise<string>>();
	const openSequence = () => sequenceStore.activeSequenceId ?? 'root';
	const endOf = (id: string) => {
		const clip = timelineStore.itemById.get(id);
		return clip && clip.from + clip.durationInFrames;
	};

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
			// Chosen before the edit: a first video added to a recording removes nothing.
			const type = footage('video') > 0 ? 'video' : 'audio';
			const total = footage(type);
			return () => {
				const left = footage(type);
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
		},
		async source(reference, { maxSeconds }) {
			const frame = /^frame:(\d+)$/.exec(reference)?.[1];
			if (frame !== undefined) {
				const last = sequenceStore.activeDurationInFrames - 1;
				if (last < 0) throw new Error('The timeline is empty, so it has no frames');
				return saveCurrentFrame(workspaceID, Math.min(Number(frame), last));
			}
			const clip = timelineStore.itemById.get(reference);
			if (clip && !clip.mediaId)
				throw new Error(`${reference} has no file. Use a frame of the timeline instead.`);
			const found = resolveProjectMediaRef(clip?.mediaId ?? reference);
			// Anything else can only be a file in Media, which the server checks.
			if (!found.media) {
				if (UUID.test(reference)) return reference;
				throw new Error(found.problem);
			}
			const { media } = found;
			if (maxSeconds && media.duration > maxSeconds)
				throw new Error(
					`${media.fileName} is ${Math.round(media.duration)} s long and this input takes ${maxSeconds} s at most`
				);
			// A linked file can be saved again under the same ID.
			const version = [media.id, media.fileSize, media.fileLastModified].join();
			const earlier = sent.get(version);
			// The file may have gone to the trash since. The project still has its own copy.
			if (earlier && !(await inMedia(workspaceID, await earlier)) && sent.get(version) === earlier)
				sent.delete(version);
			const saved = sent.get(version) ?? saveProjectMedia(workspaceID, media);
			sent.set(version, saved);
			saved.catch(() => sent.delete(version));
			return saved;
		},
		destination({ after_item, frame }) {
			const end = after_item === undefined ? undefined : endOf(after_item);
			if (after_item !== undefined && end === undefined)
				throw new Error(`${after_item} is not a clip on the open timeline`);
			return {
				sequence: openSequence(),
				after_item,
				frame: end ?? frame ?? timelineStore.currentFrame
			};
		},
		async add(mediaIDs, { sequence, after_item, frame }, signal) {
			if (sequence !== openSequence()) throw new Error('Another sequence is open');
			const files: string[] = [];
			for (const id of mediaIDs) {
				signal.throwIfAborted();
				const media = await options.importMedia(id, signal);
				if (!media) throw new Error('Another project is open');
				files.push(media.id);
			}
			// Importing takes a while, and the sequence or the clip it follows may have changed since.
			if (sequence !== openSequence()) throw new Error('Another sequence is open');
			const start = (after_item !== undefined && endOf(after_item)) || (frame ?? 0);
			return {
				id: crypto.randomUUID(),
				operation: 'video_edit',
				arguments: {
					sequence_id: sequence,
					actions: [
						{
							kind: 'timeline.place',
							args: {
								entries: files.map((media, index) => ({
									media,
									at: index === 0 ? { frames: start } : 'after'
								}))
							}
						}
					]
				}
			};
		}
	};
}
