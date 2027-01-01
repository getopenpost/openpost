import { openExternal } from '#lib/leave-app.ts';

/** The guides people open for help. */
export const DOCS_URL = 'https://openpo.st/docs';

const INTEGRATIONS_URL = `${DOCS_URL}/self-hosting/integrations`;

/** How the people who run a server turn a network on. */
export function networkSetupGuide(platform: string): string {
	return `${INTEGRATIONS_URL}/${platform === 'googlebusiness' ? 'google-business' : platform}`;
}

export function openDocs(url: string = DOCS_URL) {
	openExternal(url);
}
