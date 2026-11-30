import { browser } from '$app/environment';

const compactDestinationTabsKey = 'openpost-composer-compact-destination-tabs';

function saved(key: string): string | null {
	if (!browser) return null;
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

class ComposerPreferences {
	/** Destination tabs show only each account's picture; the name moves to the tab's tooltip. */
	compactDestinationTabs = $state(saved(compactDestinationTabsKey) === 'true');

	setCompactDestinationTabs(compact: boolean) {
		this.compactDestinationTabs = compact;
		try {
			localStorage.setItem(compactDestinationTabsKey, String(compact));
		} catch {
			// Keep the current session's choice when storage is blocked.
		}
	}
}

export const composerPreferences = new ComposerPreferences();
