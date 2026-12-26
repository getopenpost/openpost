import { redirect } from '@sveltejs/kit';
import { resolveAppPath } from '#lib/app-path.ts';

export const prerender = false;
export const ssr = false;

/** Theme Studio lived here. Themes are now made on ui.openpo.st and kept in Settings. */
export const load = () => redirect(308, resolveAppPath('/settings?tab=branding'));
