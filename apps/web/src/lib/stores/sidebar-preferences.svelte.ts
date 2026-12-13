import { browser } from '$app/env';
import {
	readLocalStorage,
	readSessionStorage,
	removeSessionStorage,
	writeLocalStorage,
	writeSessionStorage
} from '#lib/safe-storage.ts';

export type LandingPreference = 'posts' | 'compose';

const draftsStorageKey = 'openpost-sidebar-drafts';
const landingStorageKey = 'openpost-landing';
const composerSessionKey = 'openpost-composer-open';

class SidebarPreferences {
	#draftChoice = $state(browser ? readLocalStorage(draftsStorageKey) : null);
	draftsVisible = $derived(this.#draftChoice === 'true');
	draftsOnCalendar = $derived(this.#draftChoice !== 'false');
	landing = $state<LandingPreference>(
		browser && readLocalStorage(landingStorageKey) === 'compose' ? 'compose' : 'posts'
	);
	#composerRequested = false;

	setDraftsVisible(visible: boolean) {
		this.#draftChoice = String(visible);
		writeLocalStorage(draftsStorageKey, String(visible));
	}

	setLanding(landing: LandingPreference) {
		this.landing = landing;
		writeLocalStorage(landingStorageKey, landing);
	}

	/** A creator's choice during onboarding sets both defaults at once. */
	applyWritingFirstDefaults() {
		this.setDraftsVisible(true);
		this.setLanding('compose');
	}

	requestComposer() {
		this.#composerRequested = true;
		writeSessionStorage(composerSessionKey, 'true');
	}

	/** `/` is both the app entry and the composer. Only entry follows the landing preference. */
	shouldOpenComposer(hasComposerParameters: boolean): boolean {
		if (hasComposerParameters || this.landing === 'compose' || this.#composerRequested) return true;
		return readSessionStorage(composerSessionKey) === 'true';
	}

	leaveComposer() {
		this.#composerRequested = false;
		removeSessionStorage(composerSessionKey);
	}
}

export const sidebarPreferences = new SidebarPreferences();
