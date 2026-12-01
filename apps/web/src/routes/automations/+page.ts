import { redirect } from '@sveltejs/kit';
import { resolveAppPath } from '#lib/app-path.ts';

// The navigation calls this area Automations; its pages live under /workflows.
export const load = ({ url }: { url: URL }) => {
	redirect(307, resolveAppPath(`/workflows${url.search}`));
};
