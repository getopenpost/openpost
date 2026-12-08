import { browser } from '$app/env';
import { readLocalStorage, writeLocalStorage } from '#lib/safe-storage.ts';

export type PublicationView = 'list' | 'grid' | 'calendar';
export type PublicationListTab = 'scheduled' | 'published' | 'failed' | 'drafts';
const storageKey = 'openpost-publication-view';
const listTabStorageKey = 'openpost-publication-list-tab';

export function isPublicationListTab(value: string | null): value is PublicationListTab {
	return value === 'scheduled' || value === 'published' || value === 'failed' || value === 'drafts';
}

function savedListTab(): PublicationListTab {
	if (!browser) return 'scheduled';
	const value = readLocalStorage(listTabStorageKey);
	return isPublicationListTab(value) ? value : 'scheduled';
}

function savedView(): PublicationView {
	if (!browser) return 'list';
	const value = readLocalStorage(storageKey);
	return value === 'calendar' || value === 'grid' ? value : 'list';
}

class PublicationViewPreference {
	current = $state<PublicationView>(savedView());
	listTab = $state<PublicationListTab>(savedListTab());
	get listHref() {
		return this.listTab === 'scheduled' ? '/publications' : `/publications?tab=${this.listTab}`;
	}
	get gridHref() {
		return `${this.listHref}${this.listHref.includes('?') ? '&' : '?'}view=grid`;
	}
	get href() {
		return this.current === 'calendar'
			? '/calendar'
			: this.current === 'grid'
				? this.gridHref
				: this.listHref;
	}
	rememberListTab(tab: PublicationListTab) {
		this.listTab = tab;
		writeLocalStorage(listTabStorageKey, tab);
	}
	remember(view: PublicationView) {
		this.current = view;
		writeLocalStorage(storageKey, view);
	}
}

export const publicationView = new PublicationViewPreference();
