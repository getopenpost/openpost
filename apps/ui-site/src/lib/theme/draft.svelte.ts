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
interface Shelf {
	open: number;
	themes: Kept[];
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

/** One of the themes someone keeps here. */
interface Work {
	/** Tells themes apart while the site is open. */
	key: string;
	theme: ThemeManifest;
	/** What Start over returns to. */
	start: ThemeManifest;
	home?: ThemeHome;
}

const begun = (theme: ThemeManifest, home?: ThemeHome): Work => ({
	key: crypto.randomUUID(),
	theme,
	start: theme,
	home
});

/**
 * The theme being made, and the others kept beside it. Manifests are never changed in place, so a step to undo is a reference
 * and every reader sees a finished theme.
 */
class ThemeDraft {
	/** Files for the fonts someone added themselves. */
	fonts = $state.raw<ThemeFileFont[]>([]);

	#themes = $state.raw<Work[]>([begun(firstTheme)]);
	#at = $state(0);
	#work = $derived(this.#themes[this.#at]!);
	#past = $state.raw<Work[]>([]);
	#future = $state.raw<Work[]>([]);
	#drag: Drag | undefined;

	theme = $derived(this.#work.theme);
	key = $derived(this.#work.key);
	all = $derived(this.#themes.map(({ key, theme }) => ({ key, theme })));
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
		if (going) this.#put({ ...this.#work, theme: made });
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
		this.#put(previous);
	}

	redo(): void {
		const next = this.#future.at(-1);
		if (!next) return;
		this.#past = [...this.#past, this.#work];
		this.#future = this.#future.slice(0, -1);
		this.#put(next);
	}

	startOver(): void {
		this.change(this.#work.start);
	}

	/** Adds a theme and opens it. One that came from the same place before is brought up to date. */
	open(file: ThemeFile, home?: ThemeHome): void {
		this.fonts = [...this.fonts, ...file.fonts];
		const known = this.#themes.find(
			(work) => home && work.home?.themeID === home.themeID && work.home.origin === home.origin
		);
		if (!known) return this.#add(begun(file.theme, home));
		this.choose(known.key);
		this.#step({ ...known, theme: file.theme, start: file.theme });
	}

	choose(key: string): void {
		const at = this.#themes.findIndex((work) => work.key === key);
		if (at >= 0 && at !== this.#at) this.#turn(this.#themes, at);
	}

	create(): void {
		this.#add(begun({ ...firstTheme, name: this.#freeName(firstTheme.name) }));
	}

	duplicate(): void {
		this.#add(begun({ ...this.theme, name: this.#freeName(this.theme.name) }));
	}

	/** Takes the open theme away and hands back what returns it. The last one stays. */
	remove(): () => void {
		const [work, at] = [this.#work, this.#at];
		if (this.#themes.length > 1) this.#turn(this.#themes.toSpliced(at, 1), at);
		return () => this.#turn(this.#themes.toSpliced(at, 0, work), at);
	}

	addFonts(theme: ThemeManifest, fonts: ThemeFileFont[]): void {
		this.fonts = [...this.fonts, ...fonts];
		this.change(theme);
	}

	file(): ThemeFile {
		return this.#withFonts(this.theme);
	}

	#withFonts(theme: ThemeManifest): ThemeFile {
		const used = new Set(theme.fonts.map(({ id }) => id));
		return { theme, fonts: this.fonts.filter(({ id }) => used.has(id)) };
	}

	/** `My theme`, `My theme 2`, `My theme 3`. */
	#freeName(name: string): string {
		const stem = name.replace(/ \d+$/, '');
		const taken = new Set(this.#themes.map(({ theme }) => theme.name));
		let next = stem;
		for (let count = 2; taken.has(next); count += 1) next = `${stem} ${count}`;
		return next;
	}

	#add(work: Work): void {
		this.#turn([...this.#themes, work], this.#themes.length);
	}

	/** Opens a theme. Undo belongs to the one it was made in. */
	#turn(themes: Work[], at: number): void {
		this.#drag = undefined;
		this.#past = [];
		this.#future = [];
		this.#themes = themes;
		this.#at = Math.min(Math.max(at, 0), themes.length - 1);
	}

	#put(work: Work): void {
		this.#themes = this.#themes.with(this.#at, work);
	}

	keep(): void {
		const kept: Shelf = {
			open: this.#at,
			themes: this.#themes.map(({ theme, start, home }) => ({
				file: writeThemeFile(this.#withFonts(theme)),
				start: writeThemeFile({ theme: start, fonts: [] }),
				home
			}))
		};
		try {
			localStorage.setItem(KEY, JSON.stringify(kept));
		} catch {
			// Without room or permission the theme lasts as long as this tab.
		}
	}

	restore(): void {
		try {
			// SAFETY: Only this class writes this key, and every theme in it is read through `readThemeFile`.
			const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Shelf | Kept | null;
			if (!kept) return;
			// The site's first version kept a single theme.
			const { open, themes } = 'themes' in kept ? kept : { open: 0, themes: [kept] };
			const files = themes.map(({ file }) => readThemeFile(file));
			this.fonts = files.flatMap(({ fonts }) => fonts);
			this.#turn(
				themes.map(({ start, home }, index) => ({
					...begun(files[index]!.theme, home),
					start: readThemeFile(start).theme
				})),
				open
			);
		} catch {
			// A theme an older version of this site kept, and this one cannot read.
			localStorage.removeItem(KEY);
		}
	}

	#step(next: Work): void {
		this.#drag = undefined;
		this.#past = [...this.#past.slice(1 - STEPS), this.#work];
		this.#future = [];
		this.#put(next);
	}
}

export const draft = new ThemeDraft();
