import type { ReadonlyURL } from '$app/state';
import { client } from '#lib/api/client.ts';
import { apiProblem } from '#lib/errors.ts';
import type { components } from '@openpost/api-contract';
import { m } from '#lib/paraglide/messages.js';

export type InvitationPreview = components['schemas']['WorkspaceInvitationPreviewResponse'];

/** The invitation token carried in a `redirect=/invite?token=…` parameter, if any. */
export function invitationTokenFromRedirect(url: ReadonlyURL): string {
	const redirect = url.searchParams.get('redirect') ?? '';
	if (!redirect.startsWith('/invite?')) return '';
	return new URLSearchParams(redirect.slice('/invite?'.length)).get('token') ?? '';
}

/** Who invited the link holder to which workspace; `null` when the link is not valid. Throws when the server cannot tell. */
export async function loadInvitationPreview(
	token: string,
	get: typeof client.GET = client.GET
): Promise<InvitationPreview | null> {
	if (token.length < 16) return null;
	const result = await get('/workspace-invitations/preview', {
		params: { query: { token } }
	});
	if (result.data) return result.data;
	const problem = apiProblem(result);
	if (problem.status === 404 || problem.status === 422) return null;
	throw problem;
}

export function invitationRoleLabel(role: string): string {
	switch (role) {
		case 'admin':
			return m.settings_role_admin();
		case 'viewer':
			return m.settings_role_viewer();
		case 'approver':
			return m.settings_role_approver();
		default:
			return m.settings_role_editor();
	}
}

// One acceptance per person and invitation for the life of the tab. The invite
// page remounts while the workspace list refreshes; a second mount reuses the
// first request instead of accepting again.
const acceptances = new Map<string, Promise<unknown>>();

export function acceptInvitationOnce<T>(key: string, accept: () => Promise<T>): Promise<T> {
	const existing = acceptances.get(key);
	if (existing) {
		// SAFETY: a key only ever stores the promise its own accept() returned, so it resolves to T.
		return existing as Promise<T>;
	}
	const pending = accept().catch((cause: unknown) => {
		acceptances.delete(key);
		throw cause;
	});
	acceptances.set(key, pending);
	return pending;
}
