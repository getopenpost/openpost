/* oxlint-disable anti-slop/no-runtime-typeof -- This module parses localStorage JSON at its I/O boundary and validates primitive JSON fields before domain use. */
import {
	CLEANUP_SENSITIVITIES,
	type CleanupPauseMethod,
	type CleanupSensitivity
} from '../transcript/speech-cleanup';
import type {
	TranscriptionModel,
	TranscriptionQuantization
} from '@openpost/editor-shared/transcript';
import {
	DEFAULT_TRANSCRIPTION_MODEL,
	TRANSCRIPTION_LANGUAGE_OPTIONS,
	TRANSCRIPTION_MODEL_OPTIONS,
	TRANSCRIPTION_QUANTIZATION_OPTIONS
} from '../transcript/engine/models';
import {
	CAPTION_STYLE_PRESETS,
	DEFAULT_CAPTION_STYLE_PRESET_ID,
	type CaptionStylePresetId
} from '../typography/caption-style-presets';
import { storedPanelFractionsSchema, type StoredPanelFractions } from '../shell/panel-sizing';

const STORAGE_KEY = 'openpost-video-editor-settings-v1';

type JsonValue = null | boolean | number | string | JsonValue[] | JsonRecord;
interface JsonRecord {
	[key: string]: JsonValue;
}

export type MediaLibraryViewMode = 'grid' | 'list';

export type CaptionSearchMode = 'keyword' | 'semantic';

export const COLOR_PALETTES = [
	'primaries',
	'curves',
	'qualifier',
	'windows',
	'lut',
	'effects'
] as const;
export type ColorPalette = (typeof COLOR_PALETTES)[number];

export const KEYFRAME_EDITOR_VIEWS = ['sheet', 'graph', 'split'] as const;
export type KeyframeEditorView = (typeof KEYFRAME_EDITOR_VIEWS)[number];
/** Surfaces that host the keyframe editor; each remembers its own view. */
export type KeyframeEditorHost = 'edit' | 'color' | 'composition';
// A type alias (not an interface) so the settings record stays assignable to JSON.
export type KeyframeEditorViews = {
	edit: KeyframeEditorView;
	color: KeyframeEditorView;
	composition: KeyframeEditorView;
};

// Persisted layout-dock flags port FreeCut's MIT-licensed editor layout
// (Copyright (c) 2025 FreeCut): per-device sidebar open state and full-column
// expansion. Theater mode is OpenPost-specific.

export interface EditorSettingsValue {
	maxUndoHistory: number;
	autoSaveIntervalMinutes: number;
	prepareExportsWhileEditing: boolean;
	snapByDefault: boolean;
	canvasSnapEnabled: boolean;
	showWaveforms: boolean;
	showFilmstrips: boolean;
	extractFilmstrips: boolean;
	mediaLibraryViewMode: MediaLibraryViewMode;
	mediaLibraryItemSize: number;
	/** Media panel, inspector and timeline sizes as fractions per window width bucket. */
	panelFractions: StoredPanelFractions;
	sourceMonitorWidth: number;
	scopesPanelWidth: number;
	colorDockHeight: number;
	colorPalette: ColorPalette;
	colorScopesVisible: boolean | null;
	colorKeyframesVisible: boolean;
	colorKeyframeColumnWidth: number;
	keyframeSheetHeight: number;
	keyframeViews: KeyframeEditorViews;
	audioMixerHeight: number;
	defaultTranscriptionModel: TranscriptionModel;
	defaultTranscriptionLanguage: string;
	defaultTranscriptionQuantization: TranscriptionQuantization;
	captionSearchMode: CaptionSearchMode;
	defaultCaptionStylePresetId: CaptionStylePresetId;
	/** Speech cleanup: how eagerly fillers and pauses are suggested. */
	speechCleanupSensitivity: CleanupSensitivity;
	/** Speech cleanup: audio levels or the local speech model find pauses. */
	speechCleanupMethod: CleanupPauseMethod;
	leftSidebarCollapsed: boolean;
	rightSidebarCollapsed: boolean;
	leftSidebarFullColumn: boolean;
	rightSidebarFullColumn: boolean;
	theaterMode: boolean;
	/** Keep following clips in place when changing clip speed instead of rippling. */
	speedKeepOtherClipsInPlace: boolean;
}

export const DEFAULT_EDITOR_SETTINGS: EditorSettingsValue = {
	maxUndoHistory: 100,
	autoSaveIntervalMinutes: 5,
	prepareExportsWhileEditing: true,
	snapByDefault: true,
	canvasSnapEnabled: true,
	showWaveforms: true,
	showFilmstrips: true,
	extractFilmstrips: true,
	mediaLibraryViewMode: 'grid',
	mediaLibraryItemSize: 2,
	panelFractions: {},
	sourceMonitorWidth: 480,
	scopesPanelWidth: 360,
	colorDockHeight: 440,
	colorPalette: 'primaries',
	colorScopesVisible: null,
	colorKeyframesVisible: false,
	colorKeyframeColumnWidth: 460,
	keyframeSheetHeight: 240,
	keyframeViews: { edit: 'sheet', color: 'sheet', composition: 'sheet' },
	audioMixerHeight: 224,
	defaultTranscriptionModel: DEFAULT_TRANSCRIPTION_MODEL,
	defaultTranscriptionLanguage: '',
	defaultTranscriptionQuantization: 'hybrid',
	captionSearchMode: 'keyword',
	defaultCaptionStylePresetId: DEFAULT_CAPTION_STYLE_PRESET_ID,
	speechCleanupSensitivity: 'balanced',
	speechCleanupMethod: 'signal',
	leftSidebarCollapsed: false,
	rightSidebarCollapsed: false,
	leftSidebarFullColumn: true,
	rightSidebarFullColumn: false,
	theaterMode: false,
	speedKeepOtherClipsInPlace: false
};

interface SettingsStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

function clampUndoHistory(value: JsonValue | undefined): number {
	const number = typeof value === 'number' && Number.isFinite(value) ? value : 100;
	return Math.round(Math.min(200, Math.max(10, number)) / 10) * 10;
}

export const AUTO_SAVE_INTERVAL_MINUTES = [5, 10, 15, 20, 25, 30] as const;

function clampAutoSaveInterval(value: JsonValue | undefined): number {
	if (value === 0) return 0;
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		return DEFAULT_EDITOR_SETTINGS.autoSaveIntervalMinutes;
	}
	return AUTO_SAVE_INTERVAL_MINUTES.reduce((closest, candidate) =>
		Math.abs(candidate - value) < Math.abs(closest - value) ? candidate : closest
	);
}

function isTranscriptionModel(value: JsonValue | undefined): value is TranscriptionModel {
	return TRANSCRIPTION_MODEL_OPTIONS.some((option) => option.value === value);
}

function isTranscriptionQuantization(
	value: JsonValue | undefined
): value is TranscriptionQuantization {
	return TRANSCRIPTION_QUANTIZATION_OPTIONS.some((option) => option.value === value);
}

function isTranscriptionLanguage(value: JsonValue | undefined): value is string {
	return (
		typeof value === 'string' &&
		TRANSCRIPTION_LANGUAGE_OPTIONS.some((option) => option.value === value)
	);
}

function isCaptionSearchMode(value: JsonValue | undefined): value is CaptionSearchMode {
	return value === 'keyword' || value === 'semantic';
}

function normalizeLayoutFlag(value: JsonValue | undefined, fallback: boolean): boolean {
	return typeof value === 'boolean' ? value : fallback;
}

function normalizeColorPalette(value: JsonValue | undefined): ColorPalette {
	return COLOR_PALETTES.find((palette) => palette === value) ?? 'primaries';
}

function normalizeKeyframeView(
	value: JsonValue | undefined,
	fallback: KeyframeEditorView
): KeyframeEditorView {
	return KEYFRAME_EDITOR_VIEWS.find((view) => view === value) ?? fallback;
}

function normalizeKeyframeViews(value: JsonValue | undefined): KeyframeEditorViews {
	const record = value !== undefined && isJsonRecord(value) ? value : {};
	const fallback = DEFAULT_EDITOR_SETTINGS.keyframeViews;
	return {
		edit: normalizeKeyframeView(record.edit, fallback.edit),
		color: normalizeKeyframeView(record.color, fallback.color),
		composition: normalizeKeyframeView(record.composition, fallback.composition)
	};
}

function isCaptionStylePresetId(value: JsonValue | undefined): value is CaptionStylePresetId {
	return CAPTION_STYLE_PRESETS.some((preset) => preset.id === value);
}

function normalizeCaptionStylePresetId(value: JsonValue | undefined): CaptionStylePresetId {
	return isCaptionStylePresetId(value) ? value : DEFAULT_CAPTION_STYLE_PRESET_ID;
}

function normalizeMediaLibraryViewMode(value: JsonValue | undefined): MediaLibraryViewMode {
	return value === 'list' || value === 'grid'
		? value
		: DEFAULT_EDITOR_SETTINGS.mediaLibraryViewMode;
}

function clampMediaLibraryItemSize(value: JsonValue | undefined): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		return DEFAULT_EDITOR_SETTINGS.mediaLibraryItemSize;
	}
	return Math.max(1, Math.min(5, Math.round(value)));
}

function clampLayoutSize(
	value: JsonValue | undefined,
	fallback: number,
	min: number,
	max: number
): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
	return Math.round(Math.min(max, Math.max(min, value)));
}

function isJsonRecord(value: JsonValue): value is JsonRecord {
	return value !== null && !Array.isArray(value) && typeof value === 'object';
}

function parseSettingsJson(value: string): JsonValue {
	// SAFETY: JSON.parse returns only the recursive JSON value types represented above.
	return JSON.parse(value) as JsonValue;
}

export function normalizeEditorSettings(value: JsonValue): EditorSettingsValue {
	const record = isJsonRecord(value) ? value : {};
	return {
		maxUndoHistory: clampUndoHistory(record.maxUndoHistory),
		autoSaveIntervalMinutes: clampAutoSaveInterval(record.autoSaveIntervalMinutes),
		prepareExportsWhileEditing:
			typeof record.prepareExportsWhileEditing === 'boolean'
				? record.prepareExportsWhileEditing
				: DEFAULT_EDITOR_SETTINGS.prepareExportsWhileEditing,
		snapByDefault:
			typeof record.snapByDefault === 'boolean'
				? record.snapByDefault
				: DEFAULT_EDITOR_SETTINGS.snapByDefault,
		canvasSnapEnabled:
			typeof record.canvasSnapEnabled === 'boolean'
				? record.canvasSnapEnabled
				: DEFAULT_EDITOR_SETTINGS.canvasSnapEnabled,
		showWaveforms:
			typeof record.showWaveforms === 'boolean'
				? record.showWaveforms
				: DEFAULT_EDITOR_SETTINGS.showWaveforms,
		showFilmstrips:
			typeof record.showFilmstrips === 'boolean'
				? record.showFilmstrips
				: DEFAULT_EDITOR_SETTINGS.showFilmstrips,
		extractFilmstrips:
			typeof record.extractFilmstrips === 'boolean'
				? record.extractFilmstrips
				: DEFAULT_EDITOR_SETTINGS.extractFilmstrips,
		mediaLibraryViewMode: normalizeMediaLibraryViewMode(record.mediaLibraryViewMode),
		mediaLibraryItemSize: clampMediaLibraryItemSize(record.mediaLibraryItemSize),
		panelFractions: storedPanelFractionsSchema.parse(record.panelFractions ?? {}),
		sourceMonitorWidth: clampLayoutSize(record.sourceMonitorWidth, 480, 300, 720),
		scopesPanelWidth: clampLayoutSize(record.scopesPanelWidth, 360, 280, 600),
		colorDockHeight: clampLayoutSize(record.colorDockHeight, 440, 360, 720),
		colorPalette: normalizeColorPalette(record.colorPalette),
		colorScopesVisible:
			typeof record.colorScopesVisible === 'boolean' ? record.colorScopesVisible : null,
		colorKeyframesVisible: normalizeLayoutFlag(record.colorKeyframesVisible, false),
		colorKeyframeColumnWidth: clampLayoutSize(record.colorKeyframeColumnWidth, 460, 360, 640),
		keyframeSheetHeight: clampLayoutSize(record.keyframeSheetHeight, 240, 160, 520),
		keyframeViews: normalizeKeyframeViews(record.keyframeViews),
		audioMixerHeight: clampLayoutSize(record.audioMixerHeight, 224, 160, 420),
		defaultTranscriptionModel: isTranscriptionModel(record.defaultTranscriptionModel)
			? record.defaultTranscriptionModel
			: DEFAULT_EDITOR_SETTINGS.defaultTranscriptionModel,
		defaultTranscriptionLanguage: isTranscriptionLanguage(record.defaultTranscriptionLanguage)
			? record.defaultTranscriptionLanguage
			: DEFAULT_EDITOR_SETTINGS.defaultTranscriptionLanguage,
		defaultTranscriptionQuantization: isTranscriptionQuantization(
			record.defaultTranscriptionQuantization
		)
			? record.defaultTranscriptionQuantization
			: DEFAULT_EDITOR_SETTINGS.defaultTranscriptionQuantization,
		captionSearchMode: isCaptionSearchMode(record.captionSearchMode)
			? record.captionSearchMode
			: DEFAULT_EDITOR_SETTINGS.captionSearchMode,
		defaultCaptionStylePresetId: normalizeCaptionStylePresetId(record.defaultCaptionStylePresetId),
		speechCleanupSensitivity:
			CLEANUP_SENSITIVITIES.find((value) => value === record.speechCleanupSensitivity) ??
			DEFAULT_EDITOR_SETTINGS.speechCleanupSensitivity,
		speechCleanupMethod:
			record.speechCleanupMethod === 'speech'
				? 'speech'
				: DEFAULT_EDITOR_SETTINGS.speechCleanupMethod,
		leftSidebarCollapsed: normalizeLayoutFlag(
			record.leftSidebarCollapsed,
			DEFAULT_EDITOR_SETTINGS.leftSidebarCollapsed
		),
		rightSidebarCollapsed: normalizeLayoutFlag(
			record.rightSidebarCollapsed,
			DEFAULT_EDITOR_SETTINGS.rightSidebarCollapsed
		),
		leftSidebarFullColumn: normalizeLayoutFlag(
			record.leftSidebarFullColumn,
			DEFAULT_EDITOR_SETTINGS.leftSidebarFullColumn
		),
		rightSidebarFullColumn: normalizeLayoutFlag(
			record.rightSidebarFullColumn,
			record.expandedSidebar === 'right'
		),
		theaterMode: normalizeLayoutFlag(record.theaterMode, DEFAULT_EDITOR_SETTINGS.theaterMode),
		speedKeepOtherClipsInPlace: normalizeLayoutFlag(
			record.speedKeepOtherClipsInPlace,
			DEFAULT_EDITOR_SETTINGS.speedKeepOtherClipsInPlace
		)
	};
}

function browserStorage(): SettingsStorage | null {
	try {
		return 'localStorage' in globalThis ? globalThis.localStorage : null;
	} catch {
		return null;
	}
}

export function createEditorSettingsStore(storage: SettingsStorage | null = browserStorage()) {
	let initial = DEFAULT_EDITOR_SETTINGS;
	try {
		const saved = storage?.getItem(STORAGE_KEY);
		if (saved) initial = normalizeEditorSettings(parseSettingsJson(saved));
	} catch {
		initial = DEFAULT_EDITOR_SETTINGS;
	}
	const state = $state<EditorSettingsValue>({ ...initial });

	function persist(): void {
		try {
			storage?.setItem(STORAGE_KEY, JSON.stringify(state));
		} catch {
			// Private browsing and full storage must not break the editor.
		}
	}

	function set<K extends keyof EditorSettingsValue>(key: K, value: EditorSettingsValue[K]): void {
		const normalized = normalizeEditorSettings({ ...state, [key]: value });
		Object.assign(state, normalized);
		persist();
	}

	return {
		get value(): EditorSettingsValue {
			return state;
		},
		get maxUndoHistory(): number {
			return state.maxUndoHistory;
		},
		get autoSaveIntervalMinutes(): number {
			return state.autoSaveIntervalMinutes;
		},
		get prepareExportsWhileEditing(): boolean {
			return state.prepareExportsWhileEditing;
		},
		get snapByDefault(): boolean {
			return state.snapByDefault;
		},
		get canvasSnapEnabled(): boolean {
			return state.canvasSnapEnabled;
		},
		get showWaveforms(): boolean {
			return state.showWaveforms;
		},
		get showFilmstrips(): boolean {
			return state.showFilmstrips;
		},
		get extractFilmstrips(): boolean {
			return state.extractFilmstrips;
		},
		get mediaLibraryViewMode(): MediaLibraryViewMode {
			return state.mediaLibraryViewMode;
		},
		get mediaLibraryItemSize(): number {
			return state.mediaLibraryItemSize;
		},
		get panelFractions(): StoredPanelFractions {
			return state.panelFractions;
		},
		get sourceMonitorWidth(): number {
			return state.sourceMonitorWidth;
		},
		get scopesPanelWidth(): number {
			return state.scopesPanelWidth;
		},
		get colorDockHeight(): number {
			return state.colorDockHeight;
		},
		get audioMixerHeight(): number {
			return state.audioMixerHeight;
		},
		get defaultTranscriptionModel(): TranscriptionModel {
			return state.defaultTranscriptionModel;
		},
		get defaultTranscriptionLanguage(): string {
			return state.defaultTranscriptionLanguage;
		},
		get defaultTranscriptionQuantization(): TranscriptionQuantization {
			return state.defaultTranscriptionQuantization;
		},
		get captionSearchMode(): CaptionSearchMode {
			return state.captionSearchMode;
		},
		get defaultCaptionStylePresetId(): CaptionStylePresetId {
			return state.defaultCaptionStylePresetId;
		},
		get speechCleanupSensitivity(): CleanupSensitivity {
			return state.speechCleanupSensitivity;
		},
		get speechCleanupMethod(): CleanupPauseMethod {
			return state.speechCleanupMethod;
		},
		get leftSidebarCollapsed(): boolean {
			return state.leftSidebarCollapsed;
		},
		get rightSidebarCollapsed(): boolean {
			return state.rightSidebarCollapsed;
		},
		get leftSidebarFullColumn(): boolean {
			return state.leftSidebarFullColumn;
		},
		get rightSidebarFullColumn(): boolean {
			return state.rightSidebarFullColumn;
		},
		get theaterMode(): boolean {
			return state.theaterMode;
		},
		get speedKeepOtherClipsInPlace(): boolean {
			return state.speedKeepOtherClipsInPlace;
		},
		set,
		reset(): void {
			Object.assign(state, DEFAULT_EDITOR_SETTINGS);
			try {
				storage?.removeItem(STORAGE_KEY);
			} catch {
				persist();
			}
		}
	};
}

export const editorSettings = createEditorSettingsStore();
