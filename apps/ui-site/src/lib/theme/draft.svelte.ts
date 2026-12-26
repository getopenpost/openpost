import { defaultTheme } from '@openpost/ui/themes/builtins/default';
import type { ThemeManifest } from '@openpost/ui/themes/contracts';
import { themeSchemeIsReadable } from '@openpost/ui/themes/builder';
import {
	readThemeFile,
	writeThemeFile,
	type ThemeFile,
	type ThemeFileFont
} from '@openpost/ui/themes/transfer';

const KEY = 'openpost-ui-theme';
/** Changes to one control closer together than this are one step to undo. */
const ONE_STEP_MS = 900;
const STEPS = 100;

/** The workspace theme being edited, when OpenPost sent it here. */
export interface ThemeHome {
	origin: string;
	themeID: string;
}

interface Kept {
	file: string;
	start: string;
	home?: ThemeHome;
}

export function isReadable(theme: ThemeManifest): boolean {
	return theme.supportedSchemes.every((scheme) => {
		const manifest = theme.schemes[scheme];
		return manifest && themeSchemeIsReadable(manifest);
	});
}

/**
 * The theme being made. Manifests are never changed in place, so a step to undo is a reference
 * and every reader sees a finished theme.
 */
class ThemeDraft {
	theme = $state.raw<ThemeManifest>(defaultTheme);
	/** Files for the fonts someone added themselves. */
	fonts = $state.raw<ThemeFileFont[]>([]);
	/** What Start over returns to. */
	start = $state.raw<ThemeManifest>(defaultTheme);
	home = $state.raw<ThemeHome | undefined>();
	/**
	 * What the page and the examples wear. A theme whose text cannot be read is not worn, because
	 * the controls that fix it would be unreadable too.
	 */
	worn = $state.raw<ThemeManifest>(defaultTheme);

	#past = $state.raw<ThemeManifest[]>([]);
	#future = $state.raw<ThemeManifest[]>([]);
	#step: { key: string; at: number } | undefined;

	canUndo = $derived(this.#past.length > 0);
	canRedo = $derived(this.#future.length > 0);
	changed = $derived(this.theme !== this.start);

	/** `key` names the control, so dragging it is one step to undo. */
	change(next: ThemeManifest, key?: string): void {
		const now = performance.now();
		const sameStep = key && this.#step?.key === key && now - this.#step.at < ONE_STEP_MS;
		if (!sameStep) this.#past = [...this.#past.slice(1 - STEPS), this.theme];
		this.#step = key ? { key, at: now } : undefined;
		this.#future = [];
		this.#show(next);
	}

	undo(): void {
		const previous = this.#past.at(-1);
		if (!previous) return;
		this.#future = [...this.#future, this.theme];
		this.#past = this.#past.slice(0, -1);
		this.#step = undefined;
		this.#show(previous);
	}

	redo(): void {
		const next = this.#future.at(-1);
		if (!next) return;
		this.#past = [...this.#past, this.theme];
		this.#future = this.#future.slice(0, -1);
		this.#step = undefined;
		this.#show(next);
	}

	startOver(): void {
		this.change(this.start);
	}

	/** Replaces the draft with another theme. What was here stays one undo away. */
	open(file: ThemeFile, home?: ThemeHome): void {
		this.fonts = [...this.fonts, ...file.fonts];
		this.start = file.theme;
		this.home = home;
		this.change(file.theme);
	}

	addFont(theme: ThemeManifest, font: ThemeFileFont): void {
		this.fonts = [...this.fonts, font];
		this.change(theme);
	}

	file(): ThemeFile {
		const used = new Set(this.theme.fonts.map(({ id }) => id));
		return { theme: this.theme, fonts: this.fonts.filter(({ id }) => used.has(id)) };
	}

	keep(): void {
		const kept: Kept = {
			file: writeThemeFile(this.file()),
			start: writeThemeFile({ theme: this.start, fonts: [] }),
			home: this.home
		};
		try {
			localStorage.setItem(KEY, JSON.stringify(kept));
		} catch {
			// Without room or permission the theme lasts as long as this tab.
		}
	}

	restore(): void {
		try {
			const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Kept | null;
			if (!kept) return;
			const file = readThemeFile(kept.file);
			this.start = readThemeFile(kept.start).theme;
			this.fonts = file.fonts;
			this.home = kept.home;
			this.#show(file.theme);
		} catch {
			// A theme an older version of this site kept, and this one cannot read.
			localStorage.removeItem(KEY);
		}
	}

	#show(theme: ThemeManifest): void {
		this.theme = theme;
		if (isReadable(theme)) this.worn = theme;
	}
}

export const draft = new ThemeDraft();
