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

const firstTheme: ThemeManifest = {
	...defaultTheme,
	id: 'my-theme',
	revision: '1',
	name: 'My theme',
	description: ''
};

/** What the server asks of every theme. The site asks it of every change. */
function isReadable(theme: ThemeManifest): boolean {
	return theme.supportedSchemes.every((scheme) => {
		const manifest = theme.schemes[scheme];
		return manifest && themeSchemeIsReadable(manifest);
	});
}

/** A slider or picker on the move. Each of its values starts from the theme before it moved. */
interface Drag {
	key: string;
	from: ThemeManifest;
	made: ThemeManifest;
}

/** Undo brings back all of it, so a theme from OpenPost is never saved over by the one before it. */
interface Work {
	theme: ThemeManifest;
	/** What Start over returns to. */
	start: ThemeManifest;
	home?: ThemeHome;
}

/**
 * The theme being made. Manifests are never changed in place, so a step to undo is a reference
 * and every reader sees a finished theme.
 */
class ThemeDraft {
	/** Files for the fonts someone added themselves. */
	fonts = $state.raw<ThemeFileFont[]>([]);

	#work = $state.raw<Work>({ theme: firstTheme, start: firstTheme });
	#past = $state.raw<Work[]>([]);
	#future = $state.raw<Work[]>([]);
	#drag: Drag | undefined;

	theme = $derived(this.#work.theme);
	/** Fonts a workspace kept to itself. The theme still names them. */
	missingFonts = $derived([
		...new Set(
			this.theme.fonts
				.filter(({ id }) => !this.fonts.some((file) => file.id === id))
				.map(({ family }) => family)
		)
	]);
	home = $derived(this.#work.home);

	canUndo = $derived(this.#past.length > 0);
	canRedo = $derived(this.#future.length > 0);
	changed = $derived(this.#work.theme !== this.#work.start);

	/** False when the theme could not be read by the people using it. It is then left as it was. */
	change(next: ThemeManifest | undefined): boolean {
		if (!next || !isReadable(next)) return false;
		this.#step({ ...this.#work, theme: next });
		return true;
	}

	/** One step to undo for everything a control does until `drop`. */
	drag(key: string, make: (from: ThemeManifest) => ThemeManifest | undefined): boolean {
		const going =
			this.#drag?.key === key && this.#drag.made === this.theme ? this.#drag : undefined;
		const from = going?.from ?? this.theme;
		const made = make(from);
		if (!made || !isReadable(made)) return false;
		if (going) this.#work = { ...this.#work, theme: made };
		else this.change(made);
		this.#drag = { key, from, made };
		return true;
	}

	drop(): void {
		this.#drag = undefined;
	}

	undo(): void {
		const previous = this.#past.at(-1);
		if (!previous) return;
		this.#future = [...this.#future, this.#work];
		this.#past = this.#past.slice(0, -1);
		this.#work = previous;
	}

	redo(): void {
		const next = this.#future.at(-1);
		if (!next) return;
		this.#past = [...this.#past, this.#work];
		this.#future = this.#future.slice(0, -1);
		this.#work = next;
	}

	startOver(): void {
		this.change(this.#work.start);
	}

	/** Replaces the draft with another theme. What was here stays one undo away. */
	open(file: ThemeFile, home?: ThemeHome): void {
		this.fonts = [...this.fonts, ...file.fonts];
		this.#step({ theme: file.theme, start: file.theme, home });
	}

	addFonts(theme: ThemeManifest, fonts: ThemeFileFont[]): void {
		this.fonts = [...this.fonts, ...fonts];
		this.change(theme);
	}

	file(): ThemeFile {
		const used = new Set(this.theme.fonts.map(({ id }) => id));
		return { theme: this.theme, fonts: this.fonts.filter(({ id }) => used.has(id)) };
	}

	keep(): void {
		const kept: Kept = {
			file: writeThemeFile(this.file()),
			start: writeThemeFile({ theme: this.#work.start, fonts: [] }),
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
			// SAFETY: Only this class writes this key, and both themes in it are read through `readThemeFile`.
			const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Kept | null;
			if (!kept) return;
			const file = readThemeFile(kept.file);
			this.fonts = file.fonts;
			this.#work = {
				theme: file.theme,
				start: readThemeFile(kept.start).theme,
				home: kept.home
			};
		} catch {
			// A theme an older version of this site kept, and this one cannot read.
			localStorage.removeItem(KEY);
		}
	}

	#step(next: Work): void {
		this.#drag = undefined;
		this.#past = [...this.#past.slice(1 - STEPS), this.#work];
		this.#future = [];
		this.#work = next;
	}
}

export const draft = new ThemeDraft();
