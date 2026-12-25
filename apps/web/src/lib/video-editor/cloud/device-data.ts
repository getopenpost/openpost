import { browser } from '$app/env';
import { purgeCloudVideoProjectOfflineData } from './offline-project-cache';
import { purgeCloudProjectPosters } from './project-poster-cache';

// Kept apart from the project repository so sign-out can purge device data
// without the login page downloading the whole cloud project client.
export const VIDEO_PROJECT_OUTBOX_DATABASE = 'openpost-video-project-sync';
export const VIDEO_PROJECT_DEVICE_KEY = 'openpost:video-project-device-id:v1';

export function purgeCloudVideoProjectDeviceData(): void {
	if (!browser) return;
	localStorage.removeItem(VIDEO_PROJECT_DEVICE_KEY);
	indexedDB.deleteDatabase(VIDEO_PROJECT_OUTBOX_DATABASE);
	purgeCloudVideoProjectOfflineData();
	purgeCloudProjectPosters();
	void import('../export/render-ahead/piece-store')
		.then(({ purgeCloudRenderAheadData }) => purgeCloudRenderAheadData())
		.catch(() => undefined);
}
