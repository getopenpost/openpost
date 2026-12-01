/**
 * View state for one keyframe editor instance. Key selection lives in the
 * shared `keyframeSelectionStore` and record mode in `autoKeyframeStore`, so
 * the inspector, the preview gizmos and every editor host agree on them. The
 * view persists per host kind in the editor settings.
 */
import type { KeyframeProperty } from '#lib/video-editor/project/types.ts';
import {
	editorSettings,
	type KeyframeEditorHost,
	type KeyframeEditorView
} from '#lib/video-editor/settings/editor-settings.svelte.ts';

/** Lane zoom when the editor owns its time scale (1 fits the target clip). */
const MIN_ZOOM = 1;
const MAX_ZOOM = 32;

export class KeyframeEditorStore {
	readonly host: KeyframeEditorHost;
	/** Property the graph shows, the K shortcut keys and the value nudges target. */
	activeProperty = $state<KeyframeProperty | null>(null);
	/** Null follows the clip: on when it has keys, so the sheet opens on what moves. */
	animatedOnly = $state<boolean | null>(null);
	search = $state('');
	collapsedGroups = $state.raw<ReadonlySet<string>>(new Set());
	lockedProperties = $state.raw<ReadonlySet<KeyframeProperty>>(new Set());
	/** Fit-mode zoom and the first visible item-relative frame. */
	zoom = $state(1);
	scrollFrame = $state(0);
	/** One-line feedback for the last editor action, read by assistive technology. */
	status = $state('');
	/** Bumped to ask the graph to fit its content. */
	graphFitRequest = $state(0);

	constructor(host: KeyframeEditorHost) {
		this.host = host;
	}

	get view(): KeyframeEditorView {
		return editorSettings.value.keyframeViews[this.host];
	}

	setView(view: KeyframeEditorView): void {
		if (view === this.view) return;
		const views = { ...editorSettings.value.keyframeViews };
		views[this.host] = view;
		editorSettings.set('keyframeViews', views);
	}

	toggleGroup(group: string): void {
		const next = new Set(this.collapsedGroups);
		if (next.has(group)) next.delete(group);
		else next.add(group);
		this.collapsedGroups = next;
	}

	toggleLock(properties: readonly KeyframeProperty[]): void {
		const next = new Set(this.lockedProperties);
		const locked = properties.every((property) => next.has(property));
		for (const property of properties) {
			if (locked) next.delete(property);
			else next.add(property);
		}
		this.lockedProperties = next;
	}

	setZoom(zoom: number): void {
		this.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
	}

	fit(): void {
		this.zoom = 1;
		this.scrollFrame = 0;
		this.graphFitRequest += 1;
	}
}

export const KEYFRAME_ZOOM_RANGE = { min: MIN_ZOOM, max: MAX_ZOOM } as const;
