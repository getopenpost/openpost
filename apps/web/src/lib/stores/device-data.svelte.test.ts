import { expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { getHandle, saveHandle, deleteHandle } from '@openpost/editor-shared/workspace';
import { imageEditorStoreRequest } from '#lib/image-editor/local-persistence.ts';
import { recordingStore } from '#lib/voice-note/recordings.ts';
import { storeToolDraft, readToolDraft } from '#lib/composer/tool-draft-storage.ts';
import { blankImageEditorDocument } from '#lib/image-editor/document.ts';
import {
	storeLocalImageEditorRecovery,
	loadLocalImageEditorRecovery
} from '#lib/image-editor/recovery.ts';
import { registerQueryAuthorizationBoundary } from '#lib/query/authorization-boundary.ts';
import { keepFirstPost, takeFirstPost } from '#lib/first-post.ts';
import { feedbackDiagnostics } from '#lib/feedback-diagnostics.ts';
import { ScreenCaptureRecorder } from '#lib/video-editor/recorder/recorder.svelte.ts';
import { client } from '#lib/api/client.ts';
import { userProfileDefaults } from '#lib/test-fixtures/user-profile.ts';
import { createAuthStore, registerAuthQueryAuthorizationBoundary } from './auth';
import { videoLibrary } from '#lib/video-editor/library/library-store.svelte.ts';
import {
	createScratchSink,
	loadRecoverableScratchSessions,
	writeScratchRecoveryManifest
} from '#lib/video-editor/recorder/recorder-scratch.ts';

function session(signInAs?: string) {
	return createAuthStore({
		client: {
			GET: client.GET,
			POST: vi.fn().mockResolvedValue(signInAs ? { data: { user: user(signInAs) } } : {})
		},
		identifyTelemetryUser: vi.fn(),
		resetTelemetryIdentity: vi.fn()
	});
}

function user(id: string) {
	return {
		...userProfileDefaults,
		id,
		email: id + '@example.com',
		username: id,
		public_profile_enabled: false,
		is_admin: false,
		is_managed: false,
		has_password: true,
		legal_acceptance_required: false,
		email_verified: true,
		created_at: '2026-08-09T00:00:00Z'
	};
}

const local = [
	'openpost:voice-notes',
	'openpost:video-project-device-id:v1',
	'openpost:video-project-local-imports:v1',
	'openpost:video-editor:poster:123',
	'openpost_current_workspace',
	'openpost-start-theme',
	'openpost-start-answers',
	'openpost:create:accounts:123',
	'openpost:scratchpad:123',
	'openpost-command-palette-recent',
	'oauth_workspace_id',
	'oauth_mastodon_server',
	'oauth_mastodon_instance_url',
	'oauth_fediverse_instance_url',
	'oauth_fediverse_provider',
	'oauth_fediverse_server',
	'openpost:review-name',
	'openpost:repurpose:123'
];
const tab = [
	'openpost:search:123',
	'openpost:inbox:123',
	'openpost:inbox-send:123',
	'openpost_reauth_grants',
	'openpost_reauth_pending_action',
	'openpost:writing:123',
	'openpost:working:123',
	'openpost:reply:123',
	'openpost:scratchpad:123',
	'openpost:ideate:123',
	'openpost:plan-week:123',
	'openpost:x-messaging-authorization',
	'openpost:editor-handoff:return:123',
	'openpost-image-editor-export-v1:123',
	'openpost:series:123',
	'openpost:departures:123',
	'openpost-first-post:123',
	'openpost-website-start:123',
	'openpost_account_setup_handled:123',
	'openpost:review-link',
	'openpost:client-connection',
	'openpost.feedback-diagnostics',
	'openpost-composer-open'
];
const folders = [
	'openpost-video-cache-v1',
	'openpost-video-exports',
	'openpost-source-transcripts',
	'openpost-video-streams',
	'openpost-export-scratch',
	'interpolation-tmp',
	'upscale-tmp'
];
const cloudCaches = ['openpost-cloud-video-projects-v1', 'openpost-cloud-video-project-posters-v1'];

async function holdDatabase(name: string, seedStore?: string) {
	const db = await new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(name);
		request.onupgradeneeded = () => {
			if (seedStore) request.result.createObjectStore(seedStore);
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	if (seedStore) {
		const tx = db.transaction(seedStore, 'readwrite');
		tx.objectStore(seedStore).put('private', 'key');
		await new Promise<void>((resolve, reject) => {
			tx.oncomplete = () => resolve();
			tx.onabort = () => reject(tx.error);
		});
	}
	return db;
}

async function counts(db: IDBDatabase) {
	return Promise.all(
		Array.from(
			db.objectStoreNames,
			(name) =>
				new Promise<number>((resolve, reject) => {
					const request = db
						.transaction(name)
						.objectStore(name)
						.count(name.startsWith('guest-') ? 'key' : undefined);
					request.onsuccess = () => resolve(request.result);
					request.onerror = () => reject(request.error);
				})
		)
	);
}

it('assigns a free-tool draft to the first person who signs in', async () => {
	const token = crypto.randomUUID();
	await storeToolDraft(token, { version: 1, parts: ['Hello'], files: [], link: '' });
	const auth = session();
	await auth.setUser(user('first'));
	expect((await readToolDraft(token))?.parts).toEqual(['Hello']);
	auth.expireSession();
	auth.endExpiredSession();
	await session().setUser(user('first'));
	expect((await readToolDraft(token))?.parts).toEqual(['Hello']);
});

it.each(['logout', 'reload after expiry', 'account deletion'])(
	'clears private data across %s while another tab holds databases open',
	async (reason) => {
		let auth = session();
		await auth.setUser(user('first'));
		for (const key of local) localStorage.setItem(key, 'private');
		for (const key of tab) sessionStorage.setItem(key, 'private');
		localStorage.setItem('mode-watcher-mode', 'dark');
		sessionStorage.setItem('openpost:inbox-other', 'unrelated');
		const root = await navigator.storage.getDirectory();
		for (const dir of [...folders, 'openpost-image-editor-media'])
			await root.getDirectoryHandle(dir, { create: true });
		const ahead = await root.getDirectoryHandle('openpost-render-ahead-v1', { create: true });
		for (const dir of ['cloud_123', 'local']) await ahead.getDirectoryHandle(dir, { create: true });
		for (const name of cloudCaches) await caches.open(name);
		const folder = await root.getDirectoryHandle('local-project', { create: true });
		await saveHandle({
			kind: 'project-folder',
			id: 'local',
			name: folder.name,
			handle: folder,
			pickedAt: Date.now()
		});
		await recordingStore.add({
			id: 'key',
			owner: 'first',
			mimeType: 'audio/webm',
			startedAt: Date.now(),
			seconds: 1
		});
		await recordingStore.append('key', new Blob(['private']));
		for (const store of ['documents', 'guest-designs', 'guest-media'] as const) {
			await imageEditorStoreRequest(store, 'readwrite', (target) =>
				target.put({ id: 'key', design_id: 'key' })
			);
		}
		const dbs = await Promise.all([
			holdDatabase('openpost-voice-notes'),
			holdDatabase('openpost-video-project-sync', 'state'),
			holdDatabase('openpost-unsaved-drafts', 'drafts'),
			holdDatabase('openpost-tool-drafts', 'drafts'),
			holdDatabase('openpost-studio')
		]);
		try {
			if (reason === 'logout') expect(await auth.logout()).toBe(true);
			else if (reason === 'account deletion') auth.clearLocal();
			else {
				auth.expireSession();
				auth.endExpiredSession();
				auth = session();
				await auth.setUser(user('first'));
				expect(sessionStorage.getItem('openpost:writing:123')).toBe('private');
				expect(await counts(dbs[2])).toEqual([1]);
				auth = session();
			}
			await auth.setUser(user('second'));
			expect(tab.filter((key) => sessionStorage.getItem(key))).toEqual([]);
			expect(local.filter((key) => localStorage.getItem(key))).toEqual([]);
			expect(sessionStorage.getItem('openpost:inbox-other')).toBe('unrelated');
			expect(localStorage.getItem('mode-watcher-mode')).toBe('dark');
			await expect
				.poll(() => Promise.all(dbs.map(counts)))
				.toEqual([[0, 0], [0], [0], [0], [0, 1, 1]]);
			const saved = await getHandle('project-folder', 'local');
			expect(await saved?.handle.isSameEntry(folder)).toBe(true);
			await expect
				.poll(async () => (await caches.keys()).filter((name) => cloudCaches.includes(name)))
				.toEqual([]);
			await expect
				.poll(async () =>
					(await Array.fromAsync(root.keys())).filter((name) => folders.includes(name))
				)
				.toEqual([]);
			await expect.poll(async () => Array.fromAsync(ahead.keys())).not.toContain('cloud_123');
			expect(await Array.fromAsync(ahead.keys())).toContain('local');
			expect(await Array.fromAsync(root.keys())).toContain('openpost-image-editor-media');
		} finally {
			for (const db of dbs) db.close();
			await deleteHandle('project-folder', 'local');
		}
	}
);

it('keeps device-only clips and recording recovery private until their owner returns', async () => {
	const auth = session();
	const unregister = registerAuthQueryAuthorizationBoundary(auth);
	const id = crypto.randomUUID();
	try {
		await auth.setUser(user('creator'));
		await videoLibrary.load(id, '', 'creator');
		await videoLibrary.save('Private clip', { kind: 'transition', presentation: 'fade' });
		const sink = await createScratchSink('camera', 'video/webm', id);
		await sink.write(new Blob(['private']));
		await sink.close();
		await writeScratchRecoveryManifest({
			version: 1,
			sessionId: id,
			status: 'complete',
			createdAt: Date.now(),
			artifacts: [
				{
					scratchId: sink.id,
					kind: 'camera',
					mimeType: 'video/webm',
					durationMs: 1,
					startOffsetMs: 0,
					sizeBytes: 7
				}
			]
		});
		await auth.logout();
		await auth.setUser(user('other'));
		await videoLibrary.load(id, '', 'other');
		expect(videoLibrary.entries).toEqual([]);
		expect(await loadRecoverableScratchSessions()).toEqual([]);
		await auth.setUser(user('creator'));
		await videoLibrary.load(id, '', 'creator');
		expect(videoLibrary.entries.map((entry) => entry.name)).toEqual(['Private clip']);
		const recovered = await loadRecoverableScratchSessions();
		expect(await recovered[0].artifacts[0].blob.text()).toBe('private');
	} finally {
		unregister();
	}
});

it('looks up recovery by account even before shared storage is cleared', async () => {
	const auth = session();
	await auth.setUser(user('creator'));
	const unregister = registerAuthQueryAuthorizationBoundary(auth);
	const id = crypto.randomUUID();
	try {
		const document = blankImageEditorDocument({
			key: 'square',
			name: 'Square',
			width_px: 1080,
			height_px: 1080,
			default_format: 'png',
			profiles: ['instagram_feed']
		});
		const oldID = 'old-' + id;
		await imageEditorStoreRequest('documents', 'readwrite', (target) =>
			target.put({
				design_id: oldID,
				workspace_id: 'one',
				document,
				revision: 3,
				updated_at: new Date().toISOString(),
				expires_at: new Date(Date.now() + 60000).toISOString()
			})
		);
		expect(await loadLocalImageEditorRecovery(oldID)).toMatchObject({ revision: 3 });
		expect(
			await imageEditorStoreRequest('documents', 'readonly', (target) => target.get(oldID))
		).toBeUndefined();
		await storeLocalImageEditorRecovery({
			design_id: id,
			workspace_id: 'one',
			revision: 4,
			document
		});
		expect(await loadLocalImageEditorRecovery(id)).toMatchObject({ design_id: id, revision: 4 });
		// Another tab has a different identity while the database is still shared.
		const restore = registerQueryAuthorizationBoundary({
			captureIdentity: () => ({ userID: 'other', epoch: 1 }),
			settleUnauthorized: vi.fn()
		});
		try {
			expect(await loadLocalImageEditorRecovery(id)).toBeNull();
		} finally {
			restore();
		}
	} finally {
		unregister();
	}
});

it.each([undefined, ''])('shows guest work with owner %s and claims it once', async (owner) => {
	const id = crypto.randomUUID();
	const auth = session();
	const unregister = registerAuthQueryAuthorizationBoundary(auth);
	try {
		const db = await new Promise<IDBDatabase>((resolve, reject) => {
			const open = indexedDB.open('openpost-video-library', 1);
			open.onupgradeneeded = () =>
				open.result.createObjectStore('entries', { keyPath: 'id' }).createIndex('scope', 'scope');
			open.onsuccess = () => resolve(open.result);
			open.onerror = () => reject(open.error);
		});
		const tx = db.transaction('entries', 'readwrite');
		tx.objectStore('entries').put({
			id: owner === '' ? ['', id] : id,
			scope: owner === '' ? ['', id] : id,
			owner,
			name: 'Older clip',
			recipe: { kind: 'transition', presentation: 'fade' },
			position: 1,
			collection: '',
			favorite: false
		});
		tx.objectStore('entries').put({
			id: id + 'owned',
			scope: id,
			favoriteOwnerID: 'second',
			name: 'Owned'
		});
		db.close();
		const root = await navigator.storage.getDirectory();
		const dir = await root.getDirectoryHandle('recorder-scratch', { create: true });
		const scratchId = 'camera-' + id + '-test';
		const capture = await (await dir.getFileHandle(scratchId, { create: true })).createWritable();
		await capture.write('older recording');
		await capture.close();
		const manifest = await (
			await dir.getFileHandle('capture-' + id + '.json', { create: true })
		).createWritable();
		await manifest.write(
			JSON.stringify({
				version: 1,
				owner,
				sessionId: id,
				createdAt: Date.now(),
				status: 'complete',
				artifacts: [
					{
						kind: 'camera',
						scratchId,
						mimeType: 'video/webm',
						startOffsetMs: 0,
						durationMs: 100,
						sizeBytes: 15
					}
				]
			})
		);
		await manifest.close();
		const visible = async (account: string) => {
			if (account) await auth.setUser(user(account));
			await videoLibrary.load(id, '', account);
			return [
				videoLibrary.entries.some((entry) => entry.id === id),
				videoLibrary.entries.some((entry) => entry.id === id + 'owned'),
				(await loadRecoverableScratchSessions()).some((item) => item.manifest.sessionId === id)
			];
		};
		expect.soft(await visible('')).toEqual([true, false, true]);
		// The first account signs in but never opens the recorder or library.
		await auth.setUser(user('first'));
		await auth.logout();
		expect.soft(await visible('second')).toEqual([false, true, false]);
		expect(await visible('first')).toEqual([true, false, true]);
	} finally {
		unregister();
	}
});

it('drops this tab’s text when another tab changes accounts without clearing the new account’s data', async () => {
	await session().setUser(user('first'));
	keepFirstPost('workspace', 'Unsent');
	sessionStorage.setItem('openpost_reauth_grants', 'private');
	localStorage.setItem('openpost:device-owner', 'other');
	localStorage.setItem('openpost:create:accounts:other', 'new selection');
	window.dispatchEvent(
		new StorageEvent('storage', {
			key: 'openpost:device-owner',
			oldValue: 'first',
			newValue: 'other',
			storageArea: localStorage
		})
	);
	expect(takeFirstPost('workspace')).toBe('');
	expect(sessionStorage.getItem('openpost_reauth_grants')).toBeNull();
	expect(localStorage.getItem('openpost:create:accounts:other')).toBe('new selection');
});

it('keeps an unclaimed transfer across an expired account switch, then clears it on logout', async () => {
	const auth = session();
	await auth.setUser(user('first'));
	auth.endExpiredSession();
	const token = crypto.randomUUID();
	await storeToolDraft(token, { version: 1, parts: ['New transfer'], files: [], link: '' });
	const barrier = await holdDatabase('openpost-unsaved-drafts', 'drafts');
	await auth.setUser(user('second'));
	await expect.poll(() => counts(barrier)).toEqual([0]);
	barrier.close();
	expect((await readToolDraft(token))?.parts).toEqual(['New transfer']);
	await auth.logout();
	await expect.poll(() => readToolDraft(token)).toBeNull();
});

it('does not re-persist the previous feedback trail', async () => {
	const auth = session();
	await auth.setUser(user('first'));
	feedbackDiagnostics.initialize();
	feedbackDiagnostics.recordNavigation('/old');
	await auth.logout();
	feedbackDiagnostics.recordNavigation('/login');
	expect(sessionStorage.getItem('openpost.feedback-diagnostics')).not.toContain('/old');
});

it('retries unfinished folder cleanup before admitting another user', async () => {
	const auth = session();
	await auth.setUser(user('first'));
	const root = await navigator.storage.getDirectory();
	const folder = await root.getDirectoryHandle('openpost-video-exports', { create: true });
	const stream = await (await folder.getFileHandle('held', { create: true })).createWritable();
	try {
		await auth.logout();
		await expect.poll(() => localStorage.getItem('openpost:device-cleaning')).toBeTruthy();
		const blocked = session('other');
		expect(await blocked.login('other@example.com', 'test')).toMatchObject({ success: false });
		expect(blocked.captureIdentity()).toBeUndefined();
	} finally {
		await stream.close();
	}
	// A completed database sweep must not replay over a new guest draft.
	const token = crypto.randomUUID();
	await storeToolDraft(token, { version: 1, parts: ['Later'], files: [], link: '' });
	const next = session('other');
	expect(await next.login('other@example.com', 'test')).toMatchObject({ success: true });
	expect((await readToolDraft(token))?.parts).toEqual(['Later']);
	expect(next.captureIdentity()?.userID).toBe('other');
	expect(await Array.fromAsync(root.keys())).not.toContain('openpost-video-exports');
	expect(localStorage.getItem('openpost:device-cleaning')).toBeNull();
});

it('stops and keeps an active capture if the owner leaves during unmount', async () => {
	const auth = session();
	await auth.setUser(user('recorder'));
	const unregister = registerAuthQueryAuthorizationBoundary(auth);
	await userEvent.click(document.body);
	const canvas = document.createElement('canvas');
	const stream = canvas.captureStream(30);
	const ctx = canvas.getContext('2d')!;
	const frames = setInterval(() => ctx.fillRect(0, 0, 20, 20), 33);
	const recorder = new ScreenCaptureRecorder();
	try {
		await recorder.startWithSelection(
			{ screen: false, camera: true, microphone: false },
			{ countdownSeconds: 0, streams: { camera: stream } }
		);
		await expect
			.poll(
				() => {
					ctx.fillRect(0, 0, 20, 20);
					return recorder.counters.camera.bytes;
				},
				{ timeout: 6000 }
			)
			.toBeGreaterThan(0);
		auth.dropRememberedSession();
		await recorder.cancel();
		expect(await recorder.loadRecoverableArtifacts()).toEqual([]);
		await auth.setUser(user('recorder'));
		expect((await recorder.loadRecoverableArtifacts()).some((item) => item.sizeBytes > 0)).toBe(
			true
		);
	} finally {
		clearInterval(frames);
		stream.getTracks().forEach((track) => track.stop());
		unregister();
	}
});
