/*
 * The Video Editor's authored revision: a SHA-256 over everything an edit can
 * change (project fields, media, sequences, the active timeline), never the
 * playhead, selection or view. Agents pass it back as `expected_revision`.
 *
 * Timeline items, tracks, markers, transitions and media are raw collections that
 * every mutation replaces wholesale, so their digests are cached by identity. A
 * request that checks the revision several times serializes the large parts once
 * per change instead of once per check.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { editorSession } from '#lib/video-editor/editor.svelte.ts';
import { definitionReference } from '#lib/video-editor/definitions/types.ts';
import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
import { transitionsStore } from '#lib/video-editor/timeline/actions/transitions.svelte.ts';
import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
import { editorCanonicalJSON } from './browser-relay';

const partDigests = new WeakMap<object, Promise<string>>();
const mediaEntryDigests = new WeakMap<MediaMetadata, Promise<string>>();

async function sha256(text: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), (part) => part.toString(16).padStart(2, '0')).join('');
}

function partDigest(part: readonly object[]): Promise<string> {
	let digest = partDigests.get(part);
	if (!digest) {
		digest = sha256(editorCanonicalJSON(part));
		partDigests.set(part, digest);
	}
	return digest;
}

function mediaEntryDigest(media: MediaMetadata): Promise<string> {
	let digest = mediaEntryDigests.get(media);
	if (!digest) {
		const { fileHandle: _handle, ...authored } = media;
		digest = sha256(editorCanonicalJSON(authored));
		mediaEntryDigests.set(media, digest);
	}
	return digest;
}

function mediaListDigest(): Promise<string> {
	const list = mediaPool.mediaList;
	let digest = partDigests.get(list);
	if (!digest) {
		digest = Promise.all(list.map(mediaEntryDigest)).then((digests) =>
			sha256(JSON.stringify(digests))
		);
		partDigests.set(list, digest);
	}
	return digest;
}

/**
 * The open sequence is read from the live stores. Its stored copy is refreshed
 * by each autosave, which is not an edit, so only its own settings count here.
 */
function authoredCompositions() {
	const activeID = sequenceStore.activeSequenceId;
	return sequenceStore.compositions.map((composition) => {
		if (composition.id !== activeID) return $state.snapshot(composition);
		const { id, name, fps, width, height, backgroundColor, compositionControls, reusableHold } =
			composition;
		return $state.snapshot({
			id,
			name,
			fps,
			width,
			height,
			backgroundColor,
			compositionControls,
			reusableHold
		});
	});
}

/** Authored state other than the active timeline's raw collections and media pool. */
function documentFields() {
	const project = editorSession.project;
	return {
		project: project
			? {
					id: project.id,
					name: project.name,
					description: project.description,
					metadata: $state.snapshot(project.metadata),
					animation_presets: $state.snapshot(project.animationPresets ?? []),
					// Versions never change, so their references say everything.
					definitions: (project.definitions ?? []).map((entry) => [
						definitionReference(entry),
						entry.removed === true
					]),
					font_assets: $state.snapshot(project.fontAssets ?? [])
				}
			: null,
		compositions: authoredCompositions(),
		sequence_id: sequenceStore.activeSequenceId ?? 'root',
		fps: timelineStore.fps,
		in_point: timelineStore.inPoint,
		out_point: timelineStore.outPoint,
		master_volume_db: timelineStore.masterVolumeDb,
		master_muted: timelineStore.masterMuted,
		bus_audio_eq: $state.snapshot(timelineStore.busAudioEq)
	};
}

export async function videoAgentRevision(): Promise<string> {
	const [media, items, tracks, markers, transitions, pointerTracks] = await Promise.all([
		mediaListDigest(),
		partDigest(timelineStore.items),
		partDigest(timelineStore.tracks),
		partDigest(timelineStore.markers),
		partDigest(transitionsStore.list),
		partDigest(timelineStore.pointerTracks)
	]);
	return sha256(
		editorCanonicalJSON({
			document: documentFields(),
			media,
			items,
			tracks,
			markers,
			transitions,
			pointer_tracks: pointerTracks
		})
	);
}
