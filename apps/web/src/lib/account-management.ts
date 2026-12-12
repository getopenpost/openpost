import type { Workspace } from '#lib/api/client.ts';

export type AccountManagementFeedback = {
	message: string;
	retry?: () => void;
	tone: 'error' | 'success' | 'warning' | 'info';
};
export type AccountManagementLinks = {
	createWorkspaceHref: string;
	billingHref: string;
	mastodonCallbackHref: string;
	pixelfedCallbackHref: string;
};
export type CompatOAuthProvider = 'mastodon' | 'pixelfed';
export type AccountManagementContinuation =
	| {
			kind: 'external-oauth';
			url: string;
			workspaceID: string;
			fediverse?: { provider: CompatOAuthProvider; serverName?: string; instanceURL?: string };
	  }
	| {
			kind: 'fediverse-code';
			href: string;
			workspaceID: string;
			fediverse: { provider: CompatOAuthProvider; serverName?: string; instanceURL?: string };
	  };

export interface AccountManagementProps {
	workspace: Workspace | null;
	accountId?: string;
	workspaces: Workspace[];
	links: AccountManagementLinks;
	loading?: boolean;
	showInstanceSettings?: boolean;
	feedback?: AccountManagementFeedback | null;
	onFeedbackDismiss?: () => void;
	onContinue: (continuation: AccountManagementContinuation) => void;
	onAccountsChanged: () => void;
	/** Shows only the provider list, for connecting from another surface such as the composer. */
	connectOnly?: boolean;
	/**
	 * Called with the new account IDs when a connection finishes in place. When
	 * set, a first connection stays on the current surface instead of opening a
	 * fresh composer.
	 */
	onConnected?: (accountIDs: string[]) => void;
}
