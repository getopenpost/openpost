import { redirectAlias } from '$lib/route-aliases';

export const prerender = false;

export const load = ({ url }: { url: URL }) => redirectAlias('/compose', url);
