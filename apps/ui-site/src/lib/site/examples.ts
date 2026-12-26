/** Pages of the app shown with sample data. `path` is the app's own address for the page. */
export const examples = [
	{ slug: 'composer', name: 'Composer', path: '/publications/sample-post-moss-restock' },
	{ slug: 'today', name: 'Today', path: '/today' },
	{ slug: 'posts', name: 'Posts', path: '/publications' },
	{ slug: 'calendar', name: 'Calendar', path: '/calendar' },
	{ slug: 'inbox', name: 'Inbox', path: '/inbox/engagement' },
	{ slug: 'analytics', name: 'Analytics', path: '/analytics' },
	{ slug: 'ideas', name: 'Ideas', path: '/ideas' },
	{ slug: 'media', name: 'Media', path: '/media' },
	{ slug: 'automations', name: 'Automations', path: '/workflows' },
	{ slug: 'accounts', name: 'Accounts', path: '/accounts' },
	{ slug: 'settings', name: 'Settings', path: '/settings' }
] as const;
