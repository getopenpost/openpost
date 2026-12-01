import { redirectAlias } from '#lib/route-aliases.ts';

export const prerender = false;

export const load = ({ url }: { url: URL }) => redirectAlias('/compose', url);
