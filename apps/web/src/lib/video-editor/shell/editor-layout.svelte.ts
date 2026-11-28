/*
 * Editor layout state: rail panels, sidebar collapse and docking, theater
 * mode, phone panes and every persisted panel size. FreeCut (MIT, Copyright
 * (c) 2025 FreeCut) keeps sidebar visibility and full-height docking
 * independent; CSS placement keeps every panel mounted.
 */
import { tick } from 'svelte';
import { editorSession } from '../editor.svelte';
import { editorSettings } from '../settings/editor-settings.svelte';
import { shuttleScrubResume } from '../preview/shuttle-scrub-resume.svelte';
import { emitEditorSound } from '../sounds/editor-sounds';
import { editorWorkspace } from '../workspaces/editor-workspace.svelte';

export type LeftPanel =
	| 'library'
	| 'timers'
	| 'media'
	| 'stock'
	| 'text'
	| 'shapes'
	| 'backgrounds'
	| 'stickers'
	| 'effects'
	| 'transitions'
	| 'lottie'
	| 'transcript'
	| 'ai';
export type LeftRailGroup = 'media' | 'text' | 'transcript' | 'effects' | 'elements' | 'library';
export type MobileEditPane = 'assets' | 'program' | 'tools';
export type PersistedPanelSize =
	| 'assetBrowserWidth'
	| 'inspectorPanelWidth'
	| 'motionPanelWidth'
	| 'sourceMonitorWidth'
	| 'scopesPanelWidth'
	| 'timelineHeight'
	| 'colorDockHeight';

export const ALL_LEFT_PANELS: readonly LeftPanel[] = [
	'library',
	'timers',
	'media',
	'stock',
	'text',
	'shapes',
	'backgrounds',
	'stickers',
	'effects',
	'transitions',
	'lottie',
	'transcript',
	'ai'
];

const DEFAULT_LEFT_GROUP_PANELS = {
	media: 'media',
	text: 'text',
	transcript: 'transcript',
	effects: 'effects',
	elements: 'shapes',
	library: 'library'
} satisfies Record<LeftRailGroup, LeftPanel>;

export function leftGroupForPanel(panel: LeftPanel): LeftRailGroup | 'ai' {
	switch (panel) {
		case 'stock':
			return 'media';
		case 'transitions':
			return 'effects';
		case 'shapes':
		case 'backgrounds':
		case 'stickers':
		case 'lottie':
		case 'timers':
			return 'elements';
		case 'ai':
			return 'ai';
		default:
			return panel;
	}
}

const RAIL_WIDTH = '2.75rem';
const MINIMUM_PROGRAM_WIDTH = 360;
const MINIMUM_MOTION_PREVIEW_WIDTH = 480;
const MINIMUM_PROGRAM_HEIGHT = 180;
const HEADER_HEIGHT = 48;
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
	assistantPanelMounted = $state(false);

	get leftPanel(): LeftPanel {
		return this.#leftPanel;
	}

	set leftPanel(panel: LeftPanel) {
		this.#leftPanel = panel;
		if (panel === 'stock') this.stockPanelMounted = true;
		if (panel === 'ai') this.assistantPanelMounted = true;
	}

	assetBrowserWidth = $state(editorSettings.assetBrowserWidth);
	inspectorPanelWidth = $state(editorSettings.inspectorPanelWidth);
	motionPanelWidth = $state(editorSettings.motionPanelWidth);
	sourceMonitorWidth = $state(editorSettings.sourceMonitorWidth);
	scopesPanelWidth = $state(editorSettings.scopesPanelWidth);
	timelineHeight = $state(editorSettings.timelineHeight);
	colorDockHeight = $state(editorSettings.colorDockHeight);
	mixerDockLayout = $state<{ baseHeight: number; height: number } | null>(null);
	viewportWidth = $state(1280);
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
	readonly leftSidebarRail = $derived(
		this.dockActive && (this.leftSidebarCollapsed || this.theaterActive)
	);
	readonly rightSidebarRail = $derived(
		this.dockActive && (this.rightSidebarCollapsed || this.theaterActive)
	);
	readonly leftFullColumn = $derived(this.leftSidebarFullColumn && !this.theaterActive);
	readonly rightFullColumn = $derived(this.rightSidebarFullColumn && !this.theaterActive);
	readonly editGridColumns = $derived.by(() => {
		if (!this.dockActive) return '';
		const left = this.leftSidebarRail ? RAIL_WIDTH : 'var(--asset-browser-width)';
		const right = this.rightSidebarRail ? RAIL_WIDTH : 'var(--inspector-panel-width)';
		return `${left} minmax(0,1fr) ${right}`;
	});

	readonly sourceMonitorHorizontal = $derived(
		this.sourceMediaId !== null && this.viewportWidth >= 1280
	);
	readonly #minimumEditCenterWidth = $derived(
		MINIMUM_PROGRAM_WIDTH + (this.sourceMonitorHorizontal ? 300 : 0)
	);
	readonly #desktopPanelWidths = $derived.by(() => {
		let asset = Math.max(300, Math.min(480, this.assetBrowserWidth));
		let inspector = Math.max(280, Math.min(520, this.inspectorPanelWidth));
		let overflow =
			asset + inspector - Math.max(580, this.viewportWidth - this.#minimumEditCenterWidth);
		if (overflow > 0) {
			const assetReduction = Math.min(asset - 300, Math.ceil(overflow / 2));
			asset -= assetReduction;
			overflow -= assetReduction;
			const inspectorReduction = Math.min(inspector - 280, overflow);
			inspector -= inspectorReduction;
			overflow -= inspectorReduction;
			asset -= Math.min(asset - 300, overflow);
		}
		return { asset, inspector };
	});
	readonly effectiveAssetBrowserWidth = $derived(this.#desktopPanelWidths.asset);
	readonly effectiveInspectorPanelWidth = $derived(this.#desktopPanelWidths.inspector);
	readonly assetBrowserMaximum = $derived(
		Math.max(
			300,
			Math.min(
				480,
				this.viewportWidth - this.effectiveInspectorPanelWidth - this.#minimumEditCenterWidth
			)
		)
	);
	readonly inspectorPanelMaximum = $derived(
		Math.max(
			280,
			Math.min(
				520,
				this.viewportWidth - this.effectiveAssetBrowserWidth - this.#minimumEditCenterWidth
			)
		)
	);
	readonly motionPanelMaximum = $derived(
		Math.max(300, Math.min(520, this.viewportWidth - MINIMUM_MOTION_PREVIEW_WIDTH))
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
		Math.max(280, Math.min(600, this.viewportWidth - MINIMUM_MOTION_PREVIEW_WIDTH))
	);
	readonly timelinePanelMaximum = $derived(
		Math.max(180, Math.min(620, this.viewportHeight - HEADER_HEIGHT - MINIMUM_PROGRAM_HEIGHT))
	);
	readonly timelinePanelMinimum = $derived(
		this.mixerDockLayout
			? Math.min(this.timelinePanelMaximum, 180 + this.mixerDockLayout.height)
			: 180
	);
	readonly mixerPanelMaximum = $derived(
		Math.max(160, Math.min(420, this.timelinePanelMaximum - 180))
	);
	readonly colorDockMaximum = $derived(
		Math.max(
			MINIMUM_COLOR_DOCK_HEIGHT,
			Math.min(720, this.workAreaHeight - MINIMUM_COLOR_PROGRAM_HEIGHT)
		)
	);
	readonly colorDockMinimum = $derived(Math.min(360, this.colorDockMaximum));
	readonly colorDockDefault = $derived(Math.min(440, this.colorDockMaximum));
	readonly effectiveMotionPanelWidth = $derived(
		Math.min(this.motionPanelWidth, this.motionPanelMaximum)
	);
	readonly effectiveSourceMonitorWidth = $derived(
		Math.min(this.sourceMonitorWidth, this.sourceMonitorMaximum)
	);
	readonly effectiveScopesPanelWidth = $derived(
		Math.min(this.scopesPanelWidth, this.scopesPanelMaximum)
	);
	readonly effectiveTimelineHeight = $derived(
		Math.max(this.timelinePanelMinimum, Math.min(this.timelineHeight, this.timelinePanelMaximum))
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

	resizeTimeline(value: number): void {
		this.timelineHeight = value;
		if (this.mixerDockLayout) {
			this.mixerDockLayout = {
				...this.mixerDockLayout,
				baseHeight: Math.max(180, value - this.mixerDockLayout.height)
			};
		}
	}

	persistTimeline(value: number): void {
		this.persistPanelSize('timelineHeight', this.mixerDockLayout?.baseHeight ?? value);
	}

	setMixerLayout(open: boolean, height: number): void {
		if (!open) {
			if (this.mixerDockLayout) {
				this.timelineHeight = Math.min(this.mixerDockLayout.baseHeight, this.timelinePanelMaximum);
			}
			this.mixerDockLayout = null;
			return;
		}
		const baseHeight = this.mixerDockLayout?.baseHeight ?? this.timelineHeight;
		this.mixerDockLayout = { baseHeight, height };
		this.timelineHeight = Math.min(baseHeight + height, this.timelinePanelMaximum);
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
		if (group !== 'ai') this.leftGroupPanel = { ...this.leftGroupPanel, [group]: panel };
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

	activateLeftOption(value: LeftRailGroup | 'ai'): void {
		if (value === 'ai') this.toggleLeftPanel('ai');
		else this.toggleLeftGroup(value);
	}

	/** Restores the remembered rail panel for a freshly opened project. */
	restoreLeftPanel(panel: string | null | undefined): void {
		const restored = ALL_LEFT_PANELS.find((candidate) => candidate === panel);
		if (!restored) {
			this.leftPanel = 'media';
			return;
		}
		const group = leftGroupForPanel(restored);
		this.leftPanel = restored;
		if (group !== 'ai') this.leftGroupPanel = { ...this.leftGroupPanel, [group]: restored };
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
	}

	openSourceMonitor(mediaId: string): void {
		if (this.sourceMediaId !== mediaId) shuttleScrubResume.cancel();
		this.sourceMediaId = mediaId;
		this.mobileEditPane = 'program';
		if (this.viewportWidth >= 1024) return;
		void tick().then(() => {
			if (this.sourceMediaId !== mediaId || this.mobileEditPane !== 'program') return;
			document.querySelector<HTMLButtonElement>('[data-source-monitor] button')?.focus();
		});
	}
}
