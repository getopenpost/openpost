import { defaultTheme } from '@openpost/ui/themes/builtins/default';
import type { ThemeManifest } from '@openpost/ui/themes/contracts';
import { themeSchemeIsReadable } from '@openpost/ui/themes/builder';
import { writeThemeFile, type ThemeFile, type ThemeFileFont } from '@openpost/ui/themes/transfer';

import { readShelf } from './shelf.ts';
import type { ThemeHome } from './links.ts';

const KEY = 'openpost-ui-theme';
const STEPS = 100;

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
interface Work extends ThemeFile {
	/** Tells themes apart while the site is open. */
	key: string;
	/** What Start over returns to. */
	start: ThemeManifest;
	home?: ThemeHome;
}

const begun = (theme: ThemeManifest, home?: ThemeHome, fonts: ThemeFileFont[] = []): Work => ({
	fonts,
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
	#themes = $state.raw<Work[]>([begun(firstTheme)]);
	#at = $state(0);
	#work = $derived(this.#themes[this.#at]!);
	#past = $state.raw<Work[]>([]);
	#future = $state.raw<Work[]>([]);
	#drag: Drag | undefined;

	/** Files for the fonts someone added themselves. */
	fonts = $derived(this.#work.fonts);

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
		this.drop();
		this.#put(previous);
	}

	redo(): void {
		const next = this.#future.at(-1);
		if (!next) return;
		this.#past = [...this.#past, this.#work];
		this.#future = this.#future.slice(0, -1);
		this.drop();
		this.#put(next);
	}

	startOver(): void {
		this.change(this.#work.start);
	}

	/** Adds a theme and opens it. One that came from the same place before is brought up to date. */
	open(file: ThemeFile, home?: ThemeHome): void {
		const known = this.#themes.find(
			(work) => home && work.home?.themeID === home.themeID && work.home.origin === home.origin
		);
		if (!known) return this.#add(begun(file.theme, home, file.fonts));
		this.choose(known.key);
		this.#step({ ...known, ...file, start: file.theme });
	}

	choose(key: string): void {
		const at = this.#themes.findIndex((work) => work.key === key);
		if (at >= 0 && at !== this.#at) this.#turn(this.#themes, at);
	}

	create(): void {
		this.#add(begun({ ...firstTheme, name: this.#freeName(firstTheme.name) }));
	}

	duplicate(): void {
		this.#add(
			begun({ ...this.theme, name: this.#freeName(this.theme.name) }, undefined, this.file().fonts)
		);
	}

	/** Takes the open theme away and hands back what returns it. The last one stays. */
	remove(): () => void {
		const [work, at] = [this.#work, this.#at];
		if (this.#themes.length > 1) this.#turn(this.#themes.toSpliced(at, 1), at);
		return () => this.#turn(this.#themes.toSpliced(at, 0, work), at);
	}

	addFonts(theme: ThemeManifest, fonts: ThemeFileFont[]): void {
		if (isReadable(theme)) this.#step({ ...this.#work, theme, fonts: [...this.fonts, ...fonts] });
	}

	file(): ThemeFile {
		const theme = this.theme;
		const used = new Set(theme.fonts.map(({ id }) => id));
		return { theme, fonts: this.fonts.filter(({ id }) => used.has(id)) };
	}

	/** `My theme`, `My theme 2`, `My theme 3`. */
	#freeName(name: string): string {
		const stem = name.replace(/ \d+$/, '');
		const taken = new Set(this.#themes.map(({ theme }) => theme.name));
		let next = stem;
		for (let count = 2; taken.has(next); count += 1) {
			const suffix = ` ${count}`;
			next =
				[...stem]
					.slice(0, 80 - suffix.length)
					.join('')
					.trimEnd() + suffix;
		}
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
		const kept = {
			open: this.#at,
			themes: this.#themes.map(({ theme, start, home, fonts }) => ({
				file: writeThemeFile({ theme, fonts }),
				start: writeThemeFile({
					theme: start,
					fonts: fonts.filter((font) => !theme.fonts.some((face) => face.id === font.id))
				}),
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
			const { open, themes } = readShelf(localStorage.getItem(KEY) ?? 'null');
			if (themes.length)
				this.#turn(
					themes.map((work) => ({ ...work, key: crypto.randomUUID() })),
					open
				);
		} catch {
			// Storage may be unavailable in this tab.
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
