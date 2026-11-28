import { browser } from '$app/environment';

/**
 * Cloud project posters kept in this browser. The server stores no project
 * poster yet (`preview_object_key` is never written), so the editor saves one
 * here on every poster-changing save and the start page reads it back.
 */
const CACHE_NAME = 'openpost-cloud-video-project-posters-v1';

function posterURL(workspaceId: string, projectId: string): string {
	const url = new URL('/__openpost/cloud-video-projects/poster', location.origin);
	url.searchParams.set('workspace', workspaceId);
	url.searchParams.set('project', projectId);
	return url.toString();
}

function available(): boolean {
	return browser && 'caches' in window;
}

export async function writeCloudProjectPoster(
	workspaceId: string,
	projectId: string,
	poster: Blob
): Promise<void> {
	if (!available()) return;
	const cache = await caches.open(CACHE_NAME);
	await cache.put(
		posterURL(workspaceId, projectId),
		new Response(poster, {
			headers: { 'content-type': poster.type || 'image/jpeg' }
		})
	);
}

export async function readCloudProjectPoster(
	workspaceId: string,
	projectId: string
): Promise<Blob | null> {
	if (!available()) return null;
	try {
		const cache = await caches.open(CACHE_NAME);
		const response = await cache.match(posterURL(workspaceId, projectId));
		return response ? await response.blob() : null;
	} catch {
		return null;
	}
}

export function purgeCloudProjectPosters(): void {
	if (!available()) return;
	void caches.delete(CACHE_NAME);
}
