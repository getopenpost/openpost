import { createContext } from 'svelte';

const SAVED_VISIBLE_MS = 2000;

/**
 * Settings preferences save as soon as they change. The settings page shows
 * one quiet status beside its title; panels report their saves here.
 */
export class SettingsAutosave {
	saving = $state(false);
	saved = $state(false);
	private pending = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;

	/** Show "Saving" while `work` runs and "Saved" when it succeeds. Failures rethrow to the caller. */
	async track<T>(work: Promise<T>): Promise<T> {
		this.pending += 1;
		this.saving = true;
		this.saved = false;
		try {
			const value = await work;
			this.markSaved();
			return value;
		} finally {
			this.pending -= 1;
			if (this.pending === 0) this.saving = false;
		}
	}

	/** A change that applied instantly, such as a browser preference. */
	markSaved(): void {
		this.saved = true;
		clearTimeout(this.timer);
		this.timer = setTimeout(() => (this.saved = false), SAVED_VISIBLE_MS);
	}

	dispose(): void {
		clearTimeout(this.timer);
	}
}

const [getSettingsAutosaveContext, setSettingsAutosave] = createContext<SettingsAutosave>();

export { setSettingsAutosave };

/** The page's autosave status, or null outside Settings (the preferences dialog). */
export function getSettingsAutosave(): SettingsAutosave | null {
	try {
		return getSettingsAutosaveContext();
	} catch {
		return null;
	}
}
