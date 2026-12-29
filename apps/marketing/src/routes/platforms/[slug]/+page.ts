import { marketingPrerenderEntries } from '@openpost/social-images/marketing';

export const prerender = true;

export function entries() {
	return marketingPrerenderEntries('/platforms');
}
