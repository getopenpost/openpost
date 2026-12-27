/*
 * Editor layout state: rail panels, sidebar collapse and docking, theater
 * mode, phone panes and every persisted panel size. The media panel,
 * inspector and timeline are proportional (`panel-sizing.ts`); the Color page
 * and source monitor keep pixel sizes. FreeCut (MIT, Copyright (c) 2025 FreeCut)
 * keeps sidebar visibility and full-height docking independent; CSS
 * placement keeps every panel mounted.
 */
import { tick } from 'svelte';
import { editorSession } from '../editor.svelte';
import { editorSettings } from '../settings/editor-settings.svelte';
import { shuttleScrubResume } from '../preview/shuttle-scrub-resume.svelte';
import { emitEditorSound } from '../sounds/editor-sounds';
import { editorWorkspace } from '../workspaces/editor-workspace.svelte';
import {
	LAYOUT_PRESETS,
	PANEL_SIZE_KEYS,
	fractionFromPixels,
	layoutBucket,
	presetFractions,
	resolvePanelFractions,
	resolvePanelLayout,
	type LayoutPreset,
	type PanelSizeKey,
	type StoredPanelFractions
} from './panel-sizing';

export type LeftPanel =
	| 'media'
	| 'stock'
	| 'generate'
	| 'text'
	| 'effects'
	| 'transitions'
	| 'elements'
	| 'speech'
	| 'notes';
export type LeftRailGroup = 'media' | 'text' | 'speech' | 'effects' | 'elements' | 'notes';
export type MobileEditPane = 'assets' | 'program' | 'tools';
export type PersistedPanelSize = 'sourceMonitorWidth' | 'scopesPanelWidth' | 'colorDockHeight';

export const ALL_LEFT_PANELS: readonly LeftPanel[] = [
	'media',
	'stock',
	'generate',
	'text',
	'effects',
	'transitions',
	'elements',
	'speech',
	'notes'
];

/**
 * Panels remembered by older projects, before Elements became one gallery, Library left the rail
 * and Speech replaced Captions.
 */
const RETIRED_LEFT_PANELS = new Map<string, LeftPanel>([
	// The Assistant moved to its own panel.
	['ai', 'media'],
	['transcript', 'speech'],
	['shapes', 'elements'],
	['backgrounds', 'elements'],
	['stickers', 'elements'],
	['lottie', 'elements'],
	['timers', 'elements'],
	['library', 'media']
]);

const DEFAULT_LEFT_GROUP_PANELS = {
	media: 'media',
	text: 'text',
	speech: 'speech',
	effects: 'effects',
	elements: 'elements',
	notes: 'notes'
} satisfies Record<LeftRailGroup, LeftPanel>;

export function leftGroupForPanel(panel: LeftPanel): LeftRailGroup {
	switch (panel) {
		case 'stock':
		case 'generate':
			return 'media';
		case 'transitions':
			return 'effects';
		default:
			return panel;
	}
}

/** The rail beside the media panel (Tailwind `w-11`), and with a word under each icon (`w-14`). */
const RAIL_PIXELS = 44;
const LABELLED_RAIL_PIXELS = 56;
/** A shorter window would push the last icons out; a narrower one needs the width for its toolbar. */
const RAIL_LABEL_WINDOW = { width: 1100, height: 700 };
const MINIMUM_PROGRAM_WIDTH = 360;
const MINIMUM_SCOPES_PREVIEW_WIDTH = 480;
const HEADER_HEIGHT = 48;
const MINIMUM_TIMELINE_TRACKS_HEIGHT = 220;
const MINIMUM_COLOR_PROGRAM_HEIGHT = 280;
const MINIMUM_COLOR_DOCK_HEIGHT = 160;

function focusLayoutControl(selector: string): void {
	const previousFocus = document.activeElement;
	requestAnimationFrame(() => {
		const focusWasRemoved = !previousFocus?.isConnected && document.activeElement === document.body;
		if (document.activeElement !== previousFocus && !focusWasRemoved) return;
		document.querySelector<HTMLElement>(selector)?.focus();
	});
}

function toggleSound(enabled: boolean): void {
	emitEditorSound(enabled ? 'toggleOn' : 'toggleOff', editorSession.clock.isPlaying);
}

export class EditorLayout {
	#leftPanel = $state<LeftPanel>('media');
	leftGroupPanel = $state<Record<LeftRailGroup, LeftPanel>>({
		...DEFAULT_LEFT_GROUP_PANELS
	});
	mediaPanelView = $state<'project' | 'scenes'>('project');
	mobileEditPane = $state<MobileEditPane>('program');
	/** Media shown in the source monitor, or null when it is closed. */
	sourceMediaId = $state<string | null>(null);
	/** Heavy panels stay mounted (hidden) once opened, keeping their state. */
	stockPanelMounted = $state(false);
	generatePanelMounted = $state(false);
	assistantOpen = $state(false);

	get leftPanel(): LeftPanel {
		return this.#leftPanel;
	}

	set leftPanel(panel: LeftPanel) {
		this.#leftPanel = panel;
		if (panel === 'stock') this.stockPanelMounted = true;
		if (panel === 'generate') this.generatePanelMounted = true;
	}

	/** Stored fractions plus any in-progress drag, per width bucket. */
	panelFractions = $state.raw<StoredPanelFractions>(editorSettings.panelFractions);
	sourceMonitorWidth = $state(editorSettings.sourceMonitorWidth);
	scopesPanelWidth = $state(editorSettings.scopesPanelWidth);
	colorDockHeight = $state(editorSettings.colorDockHeight);
	/** Height the open audio mixer adds to the timeline, or null when closed. */
	mixerHeight = $state<number | null>(null);
	viewportWidth = $state(1280);
	#focusSourceMonitor = false;
	viewportHeight = $state(800);
	workAreaHeight = $state(0);

	leftSidebarCollapsed = $state(editorSettings.leftSidebarCollapsed);
	rightSidebarCollapsed = $state(editorSettings.rightSidebarCollapsed);
	leftSidebarFullColumn = $state(editorSettings.leftSidebarFullColumn);
	rightSidebarFullColumn = $state(editorSettings.rightSidebarFullColumn);
	theaterMode = $state(editorSettings.theaterMode);

	readonly showColorScopes = $derived(
		editorSettings.value.colorScopesVisible ?? this.viewportWidth >= 1024
	);
	readonly dockActive = $derived(editorWorkspace.current === 'edit');
	readonly theaterActive = $derived(this.theaterMode && this.dockActive);
	/** Quick trim shows the trim panel, the source and the result; the inspector stays away. */
	readonly quickTrim = $derived(this.dockActive && editorSession.quickTrim);
	/** Whether the Quick trim list shows the ranges kept or the ranges removed. */
	quickTrimMode = $state<'keep' | 'remove'>('keep');
	readonly leftSidebarRail = $derived(
		this.dockActive && !this.quickTrim && (this.leftSidebarCollapsed || this.theaterActive)
	);
	/** The Assistant takes the inspector's place beside the preview; phones show it as a sheet. */
	readonly notesVisible = $derived(
		this.dockActive &&
			!this.quickTrim &&
			this.leftPanel === 'notes' &&
			(this.viewportWidth >= 1024 ? !this.leftSidebarRail : this.mobileEditPane === 'assets')
	);
	readonly assistantDocked = $derived(this.assistantOpen && this.viewportWidth >= 1024);
	readonly rightSidebarRail = $derived(
		this.dockActive &&
			(this.rightSidebarCollapsed || this.theaterActive || this.quickTrim || this.assistantDocked)
	);
	readonly leftFullColumn = $derived(this.leftSidebarFullColumn && !this.theaterActive);
	readonly rightFullColumn = $derived(this.rightSidebarFullColumn && !this.theaterActive);
	readonly bucket = $derived(layoutBucket(this.viewportWidth));
	readonly #fractions = $derived(resolvePanelFractions(this.panelFractions, this.bucket));
	readonly sourceMonitorHorizontal = $derived(
		(this.sourceMediaId !== null || this.quickTrim) && this.viewportWidth >= 1280
	);
	/** Whether the rail has room for a word under each icon. */
	readonly railLabels = $derived(
		this.viewportWidth >= RAIL_LABEL_WINDOW.width && this.viewportHeight >= RAIL_LABEL_WINDOW.height
	);
	readonly #railWidth = $derived(this.railLabels ? LABELLED_RAIL_PIXELS : RAIL_PIXELS);
	readonly #workArea = $derived(this.workAreaHeight || this.viewportHeight - HEADER_HEIGHT);
	readonly #panels = $derived(
		resolvePanelLayout({
			viewportWidth: this.viewportWidth,
			workAreaHeight: this.#workArea,
			fractions: this.#fractions,
			railWidth: this.#railWidth,
			assetsCollapsed: this.leftSidebarRail,
			inspectorCollapsed: this.rightSidebarRail,
			centerReserve: this.sourceMonitorHorizontal ? 300 : 0
		})
	);
	/** The media panel without its rail. */
	readonly assetsPanelWidth = $derived(this.#panels.assets);
	readonly assetsPanelBounds = $derived(this.#panels.assetsBounds);
	readonly inspectorPanelBounds = $derived(this.#panels.inspectorBounds);
	/** Grid column widths: the rail plus the media panel, and the inspector or its rail. */
	readonly effectiveAssetBrowserWidth = $derived(this.#railWidth + this.#panels.assets);
	readonly effectiveInspectorPanelWidth = $derived(this.quickTrim ? 0 : this.#panels.inspector);
	readonly editGridColumns = $derived.by(() => {
		if (!this.dockActive) return '';
		return 'var(--asset-browser-width) minmax(0,1fr) var(--inspector-panel-width)';
	});
	/** Default pixel sizes for this window, used when a resize handle is double-clicked. */
	readonly panelDefaults = $derived(
		resolvePanelLayout({
			viewportWidth: this.viewportWidth,
			workAreaHeight: this.#workArea,
			fractions: presetFractions('balanced', this.bucket),
			railWidth: this.#railWidth,
			assetsCollapsed: false,
			inspectorCollapsed: false
		})
	);
	/** The preset matching the current bucket's sizes, if any. */
	readonly activePreset = $derived(
		LAYOUT_PRESETS.find((preset) => {
			const target = presetFractions(preset, this.bucket);
			return PANEL_SIZE_KEYS.every((key) => Math.abs(target[key] - this.#fractions[key]) < 0.005);
		}) ?? null
	);

	readonly sourceMonitorMaximum = $derived(
		Math.max(
			300,
			Math.min(
				720,
				this.viewportWidth -
					this.effectiveAssetBrowserWidth -
					this.effectiveInspectorPanelWidth -
					MINIMUM_PROGRAM_WIDTH
			)
		)
	);
	readonly scopesPanelMaximum = $derived(
		Math.max(280, Math.min(600, this.viewportWidth - MINIMUM_SCOPES_PREVIEW_WIDTH))
	);
	readonly timelinePanelMaximum = $derived(this.#panels.timelineBounds.max);
	readonly timelinePanelMinimum = $derived(
		this.mixerHeight
			? Math.min(this.timelinePanelMaximum, MINIMUM_TIMELINE_TRACKS_HEIGHT + this.mixerHeight)
			: this.#panels.timelineBounds.min
	);
	readonly mixerPanelMaximum = $derived(
		Math.max(160, Math.min(420, this.timelinePanelMaximum - MINIMUM_TIMELINE_TRACKS_HEIGHT))
	);
	readonly colorDockMaximum = $derived(
		Math.max(
			MINIMUM_COLOR_DOCK_HEIGHT,
			Math.min(720, this.workAreaHeight - MINIMUM_COLOR_PROGRAM_HEIGHT)
		)
	);
	readonly colorDockMinimum = $derived(Math.min(360, this.colorDockMaximum));
	readonly colorDockDefault = $derived(Math.min(440, this.colorDockMaximum));
	readonly effectiveSourceMonitorWidth = $derived(
		Math.min(this.sourceMonitorWidth, this.sourceMonitorMaximum)
	);
	readonly effectiveScopesPanelWidth = $derived(
		Math.min(this.scopesPanelWidth, this.scopesPanelMaximum)
	);
	readonly effectiveTimelineHeight = $derived(
		Math.max(
			this.timelinePanelMinimum,
			Math.min(this.#panels.timeline + (this.mixerHeight ?? 0), this.timelinePanelMaximum)
		)
	);
	readonly effectiveColorDockHeight = $derived(
		Math.max(this.colorDockMinimum, Math.min(this.colorDockHeight, this.colorDockMaximum))
	);

	measureViewport(): void {
		this.viewportWidth = window.innerWidth;
		this.viewportHeight = window.innerHeight;
	}

	persistPanelSize(key: PersistedPanelSize, value: number): void {
		editorSettings.set(key, value);
	}

	#setFraction(key: PanelSizeKey, pixels: number, persist: boolean): void {
		const total = key === 'timeline' ? this.#workArea : this.viewportWidth;
		const current = this.panelFractions[this.bucket] ?? {};
		this.panelFractions = {
			...this.panelFractions,
			[this.bucket]: {
				...current,
				[key]: fractionFromPixels(key, pixels, total)
			}
		};
		if (persist) editorSettings.set('panelFractions', this.panelFractions);
	}

	/** Live drag of the media panel (without the rail) or the inspector. */
	resizePanel(key: 'assets' | 'inspector', pixels: number): void {
		this.#setFraction(key, pixels, false);
	}

	commitPanel(key: 'assets' | 'inspector', pixels: number): void {
		this.#setFraction(key, pixels, true);
	}

	#timelineBase(value: number): number {
		return this.mixerHeight
			? Math.max(MINIMUM_TIMELINE_TRACKS_HEIGHT, value - this.mixerHeight)
			: value;
	}

	resizeTimeline(value: number): void {
		this.#setFraction('timeline', this.#timelineBase(value), false);
	}

	persistTimeline(value: number): void {
		this.#setFraction('timeline', this.#timelineBase(value), true);
	}

	setMixerLayout(open: boolean, height: number): void {
		this.mixerHeight = open ? height : null;
	}

	applyLayoutPreset(preset: LayoutPreset): void {
		this.panelFractions = {
			...this.panelFractions,
			[this.bucket]: presetFractions(preset, this.bucket)
		};
		editorSettings.set('panelFractions', this.panelFractions);
	}

	/** Default sizes for every window size, default docking, both panels open. */
	resetLayout(): void {
		this.panelFractions = {};
		editorSettings.set('panelFractions', {});
		if (this.theaterMode) this.setTheaterMode(false);
		for (const [key, value] of [
			['leftSidebarCollapsed', false],
			['rightSidebarCollapsed', false],
			['leftSidebarFullColumn', true],
			['rightSidebarFullColumn', false]
		] as const) {
			this[key] = value;
			editorSettings.set(key, value);
		}
	}

	toggleLeftSidebar(): void {
		const next = !this.leftSidebarCollapsed;
		this.leftSidebarCollapsed = next;
		editorSettings.set('leftSidebarCollapsed', next);
		toggleSound(!next);
		focusLayoutControl(
			next
				? '[data-layout-toggle="expand-left"]'
				: `[data-left-panel-tab="${this.leftPanel}"][data-tab-orientation="vertical"]`
		);
	}

	toggleRightSidebar(): void {
		if (this.assistantDocked) {
			this.expandRightSidebar();
			return;
		}
		const next = !this.rightSidebarCollapsed;
		this.rightSidebarCollapsed = next;
		editorSettings.set('rightSidebarCollapsed', next);
		toggleSound(!next);
		focusLayoutControl(
			next ? '[data-layout-toggle="expand-right"]' : '[data-layout-toggle="collapse-right"]'
		);
	}

	expandLeftSidebar(): void {
		if (this.theaterActive) this.setTheaterMode(false);
		if (this.leftSidebarCollapsed) this.toggleLeftSidebar();
	}

	expandRightSidebar(): void {
		if (this.theaterActive) this.setTheaterMode(false);
		this.assistantOpen = false;
		if (this.rightSidebarCollapsed) this.toggleRightSidebar();
	}

	toggleFullColumn(side: 'left' | 'right'): void {
		if (this.theaterActive) this.setTheaterMode(false);
		if (side === 'left') {
			this.leftSidebarFullColumn = !this.leftSidebarFullColumn;
			editorSettings.set('leftSidebarFullColumn', this.leftSidebarFullColumn);
		} else {
			this.rightSidebarFullColumn = !this.rightSidebarFullColumn;
			editorSettings.set('rightSidebarFullColumn', this.rightSidebarFullColumn);
		}
		toggleSound(side === 'left' ? this.leftSidebarFullColumn : this.rightSidebarFullColumn);
	}

	setTheaterMode(next: boolean): void {
		this.theaterMode = next;
		editorSettings.set('theaterMode', next);
		toggleSound(next);
		focusLayoutControl('[data-layout-toggle="theater"]');
	}

	openLeftPanel(panel: LeftPanel): void {
		const group = leftGroupForPanel(panel);
		this.leftGroupPanel = { ...this.leftGroupPanel, [group]: panel };
		this.leftPanel = panel;
		this.expandLeftSidebar();
	}

	openLeftGroup(group: LeftRailGroup): void {
		this.openLeftPanel(this.leftGroupPanel[group]);
	}

	toggleLeftPanel(panel: LeftPanel): void {
		if (this.leftPanel === panel && !this.leftSidebarRail) {
			this.toggleLeftSidebar();
			return;
		}
		this.openLeftPanel(panel);
	}

	toggleLeftGroup(group: LeftRailGroup): void {
		if (leftGroupForPanel(this.leftPanel) === group && !this.leftSidebarRail) {
			this.toggleLeftSidebar();
			return;
		}
		this.openLeftGroup(group);
	}

	/** Restores the remembered rail panel for a freshly opened project. */
	restoreLeftPanel(panel: string | null | undefined): void {
		const restored =
			ALL_LEFT_PANELS.find((candidate) => candidate === panel) ??
			(panel ? RETIRED_LEFT_PANELS.get(panel) : undefined);
		if (!restored) {
			this.leftPanel = 'media';
			return;
		}
		const group = leftGroupForPanel(restored);
		this.leftPanel = restored;
		this.leftGroupPanel = { ...this.leftGroupPanel, [group]: restored };
	}

	/** Opens a rail panel and shows the assets sheet on phones. */
	showLeftPanel(panel: LeftPanel): void {
		this.openLeftPanel(panel);
		this.mobileEditPane = 'assets';
	}

	/** Opens the inspector column and shows it on phones. */
	showInspector(): void {
		this.expandRightSidebar();
		this.mobileEditPane = 'tools';
	}

	openSceneBrowser(): void {
		this.leftPanel = 'media';
		this.mediaPanelView = 'scenes';
		requestAnimationFrame(() =>
			document.querySelector<HTMLInputElement>('[data-scene-browser-search]')?.focus()
		);
	}

	closeSourceMonitor(): void {
		shuttleScrubResume.cancel();
		this.sourceMediaId = null;
		this.#focusSourceMonitor = false;
	}

	openSourceMonitor(mediaId: string): void {
		if (this.sourceMediaId !== mediaId) shuttleScrubResume.cancel();
		this.sourceMediaId = mediaId;
		this.mobileEditPane = 'program';
		// Narrow layouts replace the media panel with the monitor, so focus follows it.
		this.#focusSourceMonitor = this.viewportWidth < 1024;
		if (!this.#focusSourceMonitor) return;
		void tick().then(() => {
			const monitor = document.querySelector<HTMLElement>('[data-source-monitor]');
			if (monitor) this.sourceMonitorMounted(monitor);
		});
	}

	/** Moves a pending focus request into the monitor, which loads on first use. */
	sourceMonitorMounted(monitor: HTMLElement): void {
		if (!this.#focusSourceMonitor || this.mobileEditPane !== 'program') return;
		this.#focusSourceMonitor = false;
		monitor.querySelector<HTMLButtonElement>('button')?.focus();
	}
}
