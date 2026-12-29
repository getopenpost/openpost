import { browser } from '$app/env';
import type { PlayOptions, SoundName, ThemeName } from 'cuelume';
const STORAGE_KEY = 'openpost:interface-sounds';

export const INTERFACE_SOUND_THEMES = ['signature', 'velvet', 'crisp'] as const;
export type InterfaceSoundTheme = (typeof INTERFACE_SOUND_THEMES)[number];
export type InterfaceSoundToken =
	| 'select'
	| 'confirm'
	| 'cancel'
	| 'toggleOn'
	| 'toggleOff'
	| 'delete'
	| 'error';

export interface InterfaceSoundSettings {
	enabled: boolean;
	volume: number;
	theme: InterfaceSoundTheme;
}
export const DEFAULT_INTERFACE_SOUND_SETTINGS: InterfaceSoundSettings = {
	enabled: false,
	volume: 0.6,
	theme: 'signature'
};

function isPlainObject(value: unknown): value is object {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInterfaceSoundTheme(value: unknown): value is InterfaceSoundTheme {
	return typeof value === 'string' && INTERFACE_SOUND_THEMES.some((entry) => entry === value);
}

function isSupportedVersion(raw: unknown): boolean {
	if (!isPlainObject(raw) || !('version' in raw)) return true;
	return raw.version === undefined || raw.version === 1;
}

function parseStoredSettings(raw: unknown): InterfaceSoundSettings | null {
	if (!isPlainObject(raw) || !isSupportedVersion(raw)) return null;
	const enabled: unknown = Object.getOwnPropertyDescriptor(raw, 'enabled')?.value;
	const volume: unknown = Object.getOwnPropertyDescriptor(raw, 'volume')?.value;
	const theme: unknown = Object.getOwnPropertyDescriptor(raw, 'theme')?.value;
	if (typeof enabled !== 'boolean' || typeof volume !== 'number' || !Number.isFinite(volume)) {
		return null;
	}
	if (!isInterfaceSoundTheme(theme)) return null;
	return { enabled, volume: clampVolume(volume), theme };
}

// Each OpenPost sound theme is one cuelume material; tokens name interface jobs.
const THEME_MATERIALS = {
	signature: 'default',
	velvet: 'press',
	crisp: 'mech'
} satisfies Record<InterfaceSoundTheme, ThemeName>;

export interface InterfaceSoundCue {
	name: SoundName;
	options: PlayOptions;
}

const TOKEN_CUES = {
	select: { name: 'select', options: {} },
	confirm: { name: 'success', options: {} },
	cancel: { name: 'close', options: { emphasis: 'subtle' } },
	toggleOn: { name: 'toggle', options: { direction: 'forward' } },
	toggleOff: { name: 'toggle', options: { direction: 'back' } },
	delete: { name: 'close', options: { emphasis: 'strong' } },
	error: { name: 'error', options: {} }
} satisfies Record<InterfaceSoundToken, InterfaceSoundCue>;

interface SoundStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
}

interface SoundEngine {
	bind(root?: ParentNode): void;
	play(name: SoundName, options?: PlayOptions): void;
	setEnabled(enabled: boolean): void;
	setTheme(theme: ThemeName): void;
	setVolume(volume: number): void;
}

type Cuelume = typeof import('cuelume');
let cuelume: Cuelume | undefined;
let loadingCuelume = false;
let waiting: ((engine: Cuelume) => void)[] = [];

/** Sounds are off by default, so their engine downloads only when someone has them on. */
function withCuelume(call: (engine: Cuelume) => void, load = false): void {
	if (cuelume) return call(cuelume);
	waiting.push(call);
	if (!load || loadingCuelume) return;
	loadingCuelume = true;
	void import('cuelume')
		.then((engine) => {
			cuelume = engine;
			for (const next of waiting) next(engine);
			waiting = [];
		})
		.catch(() => {
			// The next change of the setting tries again. A missing sound is not worth an error.
			loadingCuelume = false;
		});
}

const cuelumeEngine: SoundEngine = {
	bind: (root) => withCuelume((engine) => engine.bind(root)),
	play: (name, options) => withCuelume((engine) => engine.play(name, options)),
	setEnabled: (enabled) => withCuelume((engine) => engine.setEnabled(enabled), enabled),
	setTheme: (theme) => withCuelume((engine) => engine.setTheme(theme)),
	setVolume: (volume) => withCuelume((engine) => engine.setVolume(volume))
};

function browserStorage(): SoundStorage | null {
	if (!browser) return null;
	try {
		return localStorage;
	} catch {
		return null;
	}
}

function clampVolume(value: number): number {
	if (!Number.isFinite(value)) return DEFAULT_INTERFACE_SOUND_SETTINGS.volume;
	return Math.min(1, Math.max(0, value));
}

export function parseInterfaceSoundSettings(value: string | null): InterfaceSoundSettings {
	if (value === 'on' || value === 'off') {
		return { ...DEFAULT_INTERFACE_SOUND_SETTINGS, enabled: value === 'on' };
	}
	if (!value) return { ...DEFAULT_INTERFACE_SOUND_SETTINGS };
	try {
		return (
			parseStoredSettings(JSON.parse(value)) ?? {
				...DEFAULT_INTERFACE_SOUND_SETTINGS
			}
		);
	} catch {
		return { ...DEFAULT_INTERFACE_SOUND_SETTINGS };
	}
}

export function interfaceSoundCue(
	token: InterfaceSoundToken,
	theme: InterfaceSoundTheme
): InterfaceSoundCue {
	const cue = TOKEN_CUES[token];
	return {
		name: cue.name,
		options: { ...cue.options, theme: THEME_MATERIALS[theme] }
	};
}

export function createSoundPreferences(
	storage: SoundStorage | null = browserStorage(),
	engine: SoundEngine = cuelumeEngine
) {
	let enabled = $state(DEFAULT_INTERFACE_SOUND_SETTINGS.enabled);
	let volume = $state(DEFAULT_INTERFACE_SOUND_SETTINGS.volume);
	let theme = $state<InterfaceSoundTheme>(DEFAULT_INTERFACE_SOUND_SETTINGS.theme);
	let initialized = $state(false);

	function persist(): void {
		try {
			storage?.setItem(STORAGE_KEY, JSON.stringify({ version: 1, enabled, volume, theme }));
		} catch {
			// The in-memory preference still works when storage is unavailable.
		}
	}

	function initialize(root?: ParentNode): void {
		if (!browser || initialized) return;
		let storedValue: string | null = null;
		try {
			storedValue = storage?.getItem(STORAGE_KEY) ?? null;
		} catch {
			storedValue = null;
		}
		const saved = parseInterfaceSoundSettings(storedValue);
		enabled = saved.enabled;
		volume = saved.volume;
		theme = saved.theme;
		engine.setVolume(volume);
		engine.setEnabled(enabled);
		engine.setTheme(THEME_MATERIALS[theme]);
		engine.bind(root ?? document);
		initialized = true;
	}

	function playToken(token: InterfaceSoundToken, cueTheme: InterfaceSoundTheme = theme): void {
		const cue = interfaceSoundCue(token, cueTheme);
		engine.play(cue.name, cue.options);
	}

	function ensureInitialized(): boolean {
		if (!browser) return false;
		if (!initialized) initialize();
		return initialized;
	}

	return {
		get enabled(): boolean {
			return enabled;
		},
		get volume(): number {
			return volume;
		},
		get theme(): InterfaceSoundTheme {
			return theme;
		},
		get initialized(): boolean {
			return initialized;
		},
		initialize,
		setEnabled(nextEnabled: boolean): void {
			if (!ensureInitialized() || nextEnabled === enabled) return;
			if (nextEnabled) {
				enabled = true;
				engine.setEnabled(true);
				persist();
				playToken('toggleOn');
				return;
			}
			playToken('toggleOff');
			enabled = false;
			persist();
			engine.setEnabled(false);
		},
		setVolume(nextVolume: number): void {
			if (!ensureInitialized()) return;
			volume = clampVolume(nextVolume);
			engine.setVolume(volume);
			persist();
		},
		setTheme(nextTheme: InterfaceSoundTheme): void {
			if (!ensureInitialized() || nextTheme === theme) return;
			theme = nextTheme;
			engine.setTheme(THEME_MATERIALS[theme]);
			persist();
		},
		play(cue: SoundName): void {
			if (!ensureInitialized() || !enabled || volume <= 0) return;
			engine.play(cue);
		},
		playSemantic(token: InterfaceSoundToken, previewTheme?: InterfaceSoundTheme): void {
			if (!ensureInitialized() || !enabled || volume <= 0) return;
			playToken(token, previewTheme ?? theme);
		},
		reset(): void {
			if (!ensureInitialized()) return;
			enabled = DEFAULT_INTERFACE_SOUND_SETTINGS.enabled;
			volume = DEFAULT_INTERFACE_SOUND_SETTINGS.volume;
			theme = DEFAULT_INTERFACE_SOUND_SETTINGS.theme;
			engine.setTheme(THEME_MATERIALS[theme]);
			engine.setVolume(volume);
			engine.setEnabled(enabled);
			persist();
		}
	};
}

export const soundPreferences = createSoundPreferences();
