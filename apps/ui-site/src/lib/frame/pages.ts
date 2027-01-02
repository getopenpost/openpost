import type { Component } from 'svelte';

const routes = '../../../../web/src/routes';
// The app's route types name the app's routes. A glob keeps them out of this project.
const pages = import.meta.glob<{ default: Component }>([
	'../../../../web/src/routes/+page.svelte',
	'../../../../web/src/routes/{today,calendar,publications,analytics,ideas,media,settings,workflows,studio,accounts,links}/+page.svelte',
	'../../../../web/src/routes/inbox/*/+page.svelte',
	'../../../../web/src/routes/workflows/copies/+page.svelte'
]);

/** The app's page at one of its own addresses, when it is among the examples. */
export const appPage = (pathname: string): (typeof pages)[string] | undefined =>
	pages[`${routes}${pathname.replace(/\/$/, '')}/+page.svelte`];

export const isExample = (pathname: string): boolean =>
	appPage(pathname) !== undefined || /^\/publications\/[^/]+$/.test(pathname);
