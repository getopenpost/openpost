/**
 * App-wide command palette (⌘K on Apple platforms, Ctrl+K elsewhere).
 *
 * The palette shows whatever its providers return. A provider is a function
 * that returns groups of commands; the dialog calls it inside `$derived`, so
 * any reactive state the provider reads (the current workspace, an editor's
 * selection) keeps its commands current without a manual refresh.
 *
 * Register a provider for as long as its commands make sense, and call the
 * returned function to remove it, usually from a component's teardown:
 *
 * ```ts
 * $effect(() =>
 *   registerCommandProvider('video-editor', () => [
 *     { id: 'video-editor', heading: m.editor_start_video_title(), items: [
 *       { id: 'video-editor:split', label: m.split(), shortcut: 's', run: split }
 *     ] }
 *   ], { order: -10 })
 * );
 * ```
 *
 * Item ids must be unique across providers and stable across renders: Recent
 * stores them (and only them) in localStorage, then resolves each id against
 * the current providers, so a command that no longer exists simply drops out.
 * `shortcut` uses the editor binding grammar (`mod+shift+k`) and is only
 * displayed; the owning surface keeps handling the key itself. A disabled
 * item stays visible with its `reason` so people learn why it cannot run.
 * Lower `order` sorts a provider's groups first (the app's built-ins use 0).
 */
import { untrack } from 'svelte';
import { z } from 'zod';
import type { Finding } from '@openpost/query-catalog';
import type { ThemeIconRole } from '@openpost/ui/themes/index';

export interface CommandPaletteItem {
	/** Unique and stable across renders, e.g. `nav:settings:profile`. */
	id: string;
	label: string;
	/** Extra search terms. The label is always searched. */
	keywords?: readonly string[];
	icon?: ThemeIconRole;
	/** Muted text after the label, such as the page a command belongs to. */
	context?: string;
	/** Display-only binding in editor grammar, formatted with `formatShortcut`. */
	shortcut?: string;
	disabled?: boolean;
	/** Why a disabled item cannot run, phrased as what to do about it. */
	reason?: string;
	/** What Enter does, when the label alone does not say it. */
	enterLabel?: string;
	/** Found by searching, but left out of the list the palette opens with. */
	searchOnly?: boolean;
	/** Runs without closing the palette, for a command that asks for one more choice in it. */
	keepsOpen?: boolean;
	/** Never listed under Recent, such as a row that only makes sense for one search. */
	passing?: boolean;
	/** Something the workspace holds. The row shows it instead of an icon and a label. */
	finding?: Finding;
	run(): void | Promise<void>;
}

export interface CommandPaletteGroup {
	id: string;
	heading: string;
	items: readonly CommandPaletteItem[];
}

export type CommandProvider = () => readonly CommandPaletteGroup[];

export interface CommandProviderOptions {
	/** Lower sorts first. Built-in app commands use 0. */
	order?: number;
}

interface RegisteredProvider {
	id: string;
	provider: CommandProvider;
	order: number;
	sequence: number;
}

export const commandPaletteRecentStorageKey = 'openpost-command-palette-recent';
export const commandPaletteRecentLimit = 5;

/** Stored recent command ids; anything else in the key is ignored. */
const recentIdsSchema = z.array(z.string());

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function browserStorage(): StorageLike | null {
	try {
		return globalThis.localStorage ?? null;
	} catch {
		return null;
	}
}

export class CommandPaletteState {
	isOpen = $state(false);
	/** The search text. Every close clears it so the next open starts fresh. */
	query = $state('');
	/** The draft picker that "Plan a draft…" opens inside the palette. */
	planningDraft = $state(false);
	#providers = $state.raw<readonly RegisteredProvider[]>([]);
	#recentIds = $state.raw<readonly string[]>([]);
	#sequence = 0;
	readonly #storage: () => StorageLike | null;

	constructor(storage: () => StorageLike | null = browserStorage) {
		this.#storage = storage;
		this.#recentIds = this.#readRecent();
	}

	open() {
		this.isOpen = true;
	}

	close() {
		this.isOpen = false;
		this.query = '';
		this.planningDraft = false;
	}

	toggle() {
		if (this.isOpen) this.close();
		else this.open();
	}

	/** Most recently run first, at most `commandPaletteRecentLimit`. */
	get recentIds(): readonly string[] {
		return this.#recentIds;
	}

	/**
	 * Adds a provider and returns the function that removes it. Registering an
	 * id again replaces the earlier provider; an older unregister function then
	 * leaves the replacement in place.
	 */
	registerCommandProvider(
		id: string,
		provider: CommandProvider,
		options: CommandProviderOptions = {}
	): () => void {
		const entry: RegisteredProvider = {
			id,
			provider,
			order: options.order ?? 0,
			sequence: ++this.#sequence
		};
		// Untracked so registering from an `$effect` does not depend on the list it writes.
		untrack(() => {
			this.#providers = [...this.#providers.filter((existing) => existing.id !== id), entry];
		});
		return () =>
			untrack(() => {
				this.#providers = this.#providers.filter((existing) => existing !== entry);
			});
	}

	/** Every registered group, by provider order then registration order. */
	groups(): CommandPaletteGroup[] {
		return [...this.#providers]
			.sort((a, b) => a.order - b.order || a.sequence - b.sequence)
			.flatMap((entry) => entry.provider());
	}

	/** Recent items that still exist, most recent first. */
	recentItems(groups: readonly CommandPaletteGroup[] = this.groups()): CommandPaletteItem[] {
		const byId = new Map<string, CommandPaletteItem>();
		for (const group of groups) {
			for (const item of group.items) if (!byId.has(item.id)) byId.set(item.id, item);
		}
		return this.#recentIds.flatMap((id) => {
			const item = byId.get(id);
			return item ? [item] : [];
		});
	}

	/** Closes the palette, remembers the item and runs it. */
	async run(item: CommandPaletteItem): Promise<void> {
		if (item.disabled) return;
		if (item.keepsOpen) this.query = '';
		else this.close();
		if (!item.passing) this.remember(item.id);
		await item.run();
	}

	remember(id: string) {
		this.#recentIds = [id, ...this.#recentIds.filter((existing) => existing !== id)].slice(
			0,
			commandPaletteRecentLimit
		);
		try {
			this.#storage()?.setItem(commandPaletteRecentStorageKey, JSON.stringify(this.#recentIds));
		} catch {
			// Recent stays in memory for this session when storage is blocked.
		}
	}

	#readRecent(): string[] {
		try {
			const parsed = recentIdsSchema.safeParse(
				JSON.parse(this.#storage()?.getItem(commandPaletteRecentStorageKey) ?? '[]')
			);
			return parsed.success ? parsed.data.slice(0, commandPaletteRecentLimit) : [];
		} catch {
			return [];
		}
	}
}

export const commandPalette = new CommandPaletteState();

export function registerCommandProvider(
	id: string,
	provider: CommandProvider,
	options?: CommandProviderOptions
): () => void {
	return commandPalette.registerCommandProvider(id, provider, options);
}
