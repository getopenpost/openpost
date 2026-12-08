import { browser } from '$app/env';
import { readLocalStorage, writeLocalStorage } from '#lib/safe-storage.ts';

const compactDestinationTabsKey = 'openpost-composer-compact-destination-tabs';

class ComposerPreferences {
	/** Destination tabs show only each account's picture; the name moves to the tab's tooltip. */
	compactDestinationTabs = $state(
		browser && readLocalStorage(compactDestinationTabsKey) === 'true'
	);

	setCompactDestinationTabs(compact: boolean) {
		this.compactDestinationTabs = compact;
		writeLocalStorage(compactDestinationTabsKey, String(compact));
	}
}

export const composerPreferences = new ComposerPreferences();
