import type { PrimaryNavigationItem } from '#lib/app-navigation.ts';
import { m } from '#lib/paraglide/messages.js';
import type { ThemeIconRole } from '@openpost/ui/themes/index';

type NavigationID = PrimaryNavigationItem['id'];

/** The icon of a destination, the same in the sidebar, the bottom bar and the More menu. */
export function navigationIcon(id: NavigationID): ThemeIconRole {
	switch (id) {
		case 'new':
			return 'compose';
		case 'today':
			return 'home';
		case 'publications':
			return 'publications';
		case 'review':
			return 'check';
		case 'analytics':
			return 'analytics';
		case 'links':
			return 'link';
		case 'ideate':
			return 'sparkles';
		case 'communications':
			return 'communications';
		case 'media':
			return 'media';
		case 'workflows':
			return 'repeat';
		case 'studio':
			return 'editors';
		case 'accounts':
			return 'organization';
		case 'settings':
			return 'settings';
	}
}

export function navigationLabel(id: NavigationID): string {
	switch (id) {
		case 'new':
			return m.common_new_post();
		case 'today':
			return m.common_today();
		case 'publications':
			return m.common_posts();
		case 'review':
			return m.nav_review();
		case 'analytics':
			return m.common_analytics();
		case 'links':
			return m.compose_ai_context_links();
		case 'ideate':
			return m.common_create();
		case 'communications':
			return m.common_inbox();
		case 'media':
			return m.common_media();
		case 'workflows':
			return m.nav_automations();
		case 'studio':
			return m.nav_studio();
		case 'accounts':
			return m.common_accounts();
		case 'settings':
			return m.common_settings();
	}
}
