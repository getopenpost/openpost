import { client } from '#lib/api/client.ts';

// Keep one request identity while the form is open. If the response was lost,
// resubmitting the same intent returns the workspace that already exists.
export function workspaceCreationAttempt() {
	let previous: { actor: string; name: string; organization: string; key: string } | undefined;
	return (actor: string, name: string, organization = '') => {
		if (
			previous?.actor !== actor ||
			previous.name !== name ||
			previous.organization !== organization
		) {
			previous = { actor, name, organization, key: crypto.randomUUID() };
		}
		return client.POST('/workspaces', {
			params: { header: { 'Idempotency-Key': previous.key } },
			body: { name, organization_id: organization || undefined }
		});
	};
}
