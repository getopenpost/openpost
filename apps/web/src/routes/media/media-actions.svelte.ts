/**
 * Media Library mutations. Each one writes through the API, then reconciles
 * the query cache for its Workspace; the list re-renders from the cache.
 *
 * A mutation captures the signed-in session and Workspace when it starts.
 * When either has changed by the time it settles, it writes nothing and
 * reports nothing: the next actor's library never sees an old actor's result.
 */
import { goto } from '$app/navigation';
import { client } from '#lib/api/client.ts';
import { resolveAppPath } from '#lib/app-path.ts';
import { toUserMessage } from '#lib/errors.ts';
import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
import { uploadMediaFile } from '#lib/media-upload-client.ts';
import {
	MediaBatchDeletionRejected,
	remainingMediaDeletionIDs,
	requestRecoverableMediaBatchDeletion
} from '#lib/media-batch-deletion.ts';
import { createMediaTag, updateMediaTagItems } from '#lib/media-tags.ts';
import { canDeleteMedia, type MediaItem } from '#lib/media-presentation.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryClient } from '#lib/query/client.ts';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent,
	settleQueryMutationSession,
	type QueryMutationSession
} from '#lib/query/authorization-boundary.ts';
import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
import { mediaQueryKeys, reconcileMediaListItemMutation } from '@openpost/query-catalog';
import { soundPreferences } from '#lib/stores/sound-preferences.svelte.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { showToast } from '#lib/toast.ts';
import type { MediaLibrary } from './media-library.svelte';

interface MutationContext {
	session: QueryMutationSession;
	workspaceID: string;
}

type ListItemUpdate = Parameters<typeof reconcileMediaListItemMutation>[1]['update'];

/** Posts accept at most four attachments on most networks; the composer enforces the rest. */
export const MEDIA_POST_LIMIT = 4;

/** The parts of an API problem response that `toUserMessage` reads. */
interface APIProblem {
	detail?: string | null;
}

/** An API problem response with its HTTP status, as an error `toUserMessage` can explain. */
function problem(error: APIProblem, response: Response) {
	return { detail: error.detail ?? undefined, status: response.status };
}

const MIME_EXTENSIONS = new Map([
	['image/jpeg', 'jpg'],
	['image/png', 'png'],
	['image/webp', 'webp'],
	['image/gif', 'gif'],
	['video/mp4', 'mp4'],
	['video/webm', 'webm'],
	['audio/mpeg', 'mp3'],
	['audio/wav', 'wav'],
	['audio/ogg', 'ogg']
]);

function extensionForMime(mimeType: string): string {
	return MIME_EXTENSIONS.get(mimeType) ?? 'bin';
}

export function mediaFilename(media: MediaItem): string {
	return media.original_filename || `${media.id}.${extensionForMime(media.mime_type)}`;
}

export class MediaActions {
	readonly #library: MediaLibrary;
	#active = true;
	/** Number of tag or favorite writes in flight, for disabling repeat clicks. */
	busy = $state(0);

	constructor(library: MediaLibrary) {
		this.#library = library;
	}

	dispose(): void {
		this.#active = false;
	}

	#capture(): MutationContext {
		return { session: captureQueryMutationSession(), workspaceID: this.#library.workspaceID };
	}

	#current(context: MutationContext): boolean {
		return (
			this.#active &&
			queryMutationSessionIsCurrent(context.session) &&
			context.workspaceID === this.#library.workspaceID
		);
	}

	#fail(context: MutationContext, cause: unknown, fallback: string): void {
		const message = toUserMessage(cause, fallback);
		if (this.#current(context)) showToast(message, 'error');
	}

	/** Refetches the visible lists, then steps back a page if the current one emptied. */
	async #refreshLists(context: MutationContext): Promise<boolean> {
		const reconciled = await reconcileQueryMutation(queryClient, context.session, {
			invalidate: [{ queryKey: mediaQueryKeys.lists(context.workspaceID) }]
		});
		if (!reconciled || !this.#current(context)) return false;
		this.#library.clampPage();
		return true;
	}

	async #patchItem(context: MutationContext, mediaID: string, update: ListItemUpdate) {
		return reconcileMediaListItemMutation(queryClient, {
			workspaceId: context.workspaceID,
			mediaId: mediaID,
			update,
			canReconcile: () => queryMutationSessionIsCurrent(context.session)
		});
	}

	async setFavorite(ids: string[], favorite: boolean): Promise<void> {
		const context = this.#capture();
		const targets = this.#library.items.filter(
			(item) => ids.includes(item.id) && item.is_favorite !== favorite
		);
		this.busy++;
		try {
			for (const media of targets) {
				const { data, error, response } = await client.PATCH('/media/{id}/favorite', {
					params: { path: { id: media.id } }
				});
				if (!settleQueryMutationSession(context.session, response)) return;
				if (error) throw problem(error, response);
				const next = data?.is_favorite ?? favorite;
				await this.#patchItem(context, media.id, (item) => ({ ...item, is_favorite: next }));
				if (!this.#current(context)) return;
			}
			const discovery = this.#library.discovery;
			if (discovery.favoritesOnly || discovery.lifecycleView === 'temporary') {
				await this.#refreshLists(context);
			}
		} catch (cause) {
			this.#fail(context, cause, m.media_favorite_failed());
		} finally {
			this.busy--;
		}
	}

	toggleFavorite(media: MediaItem): Promise<void> {
		return this.setFavorite([media.id], !media.is_favorite);
	}

	/** Adds or removes one tag on every listed item. */
	async setTag(ids: string[], tagID: string, add: boolean): Promise<boolean> {
		if (ids.length === 0) return false;
		const context = this.#capture();
		this.busy++;
		try {
			await updateMediaTagItems(context.workspaceID, tagID, ids, add ? 'add' : 'remove');
			if (!this.#current(context)) return false;
			await this.#refreshLists(context);
			if (!this.#current(context)) return false;
			if (ids.length > 1) {
				showToast(
					add
						? m.media_organization_tagged({ count: ids.length })
						: m.media_organization_removed({ count: ids.length, kind: m.media_organization_tag() }),
					'success'
				);
			}
			return true;
		} catch (cause) {
			this.#fail(context, cause, m.media_tag_update_failed());
			return false;
		} finally {
			this.busy--;
		}
	}

	/** Creates a tag and, when items are given, assigns it to them in the same step. */
	async createTag(name: string, ids: string[] = []): Promise<boolean> {
		const trimmed = name.trim();
		if (!trimmed) return false;
		const context = this.#capture();
		this.busy++;
		try {
			const tag = await createMediaTag(context.workspaceID, trimmed);
			if (!this.#current(context)) return false;
			if (ids.length > 0) return await this.setTag(ids, tag.id, true);
			showToast(m.media_tag_created(), 'success');
			return true;
		} catch (cause) {
			this.#fail(context, cause, m.media_tag_create_failed());
			return false;
		} finally {
			this.busy--;
		}
	}

	/**
	 * Moves media to Trash at once and offers Undo. Trash keeps media for
	 * seven days, so no confirmation is needed. Returns the IDs still in use.
	 */
	async trash(items: MediaItem[]): Promise<MediaItem[]> {
		const blocked = items.filter((item) => !canDeleteMedia(item));
		const ids = items.filter((item) => canDeleteMedia(item)).map((item) => item.id);
		if (ids.length === 0) return blocked;
		const context = this.#capture();
		try {
			const result = await requestRecoverableMediaBatchDeletion(ids, async (requestedIDs) => {
				const { data, error, response } = await client.POST('/media/batch-delete', {
					body: { media_ids: requestedIDs }
				});
				if (!settleQueryMutationSession(context.session, response)) {
					return { deleted: 0, failed_ids: requestedIDs };
				}
				if (error)
					throw new MediaBatchDeletionRejected(
						toUserMessage(problem(error, response), m.media_delete_failed())
					);
				return data ?? { deleted: 0, failed_ids: requestedIDs };
			});
			if (!queryMutationSessionIsCurrent(context.session)) return blocked;
			const remaining = new Set(remainingMediaDeletionIDs(ids, result));
			const deleted = ids.filter((id) => !remaining.has(id));
			await reconcileQueryMutation(queryClient, context.session, {
				reconcile: () => {
					for (const id of deleted) {
						queryClient.removeQueries({
							queryKey: mediaQueryKeys.usage(context.workspaceID, id),
							exact: true
						});
					}
				},
				invalidate: [{ queryKey: mediaQueryKeys.lists(context.workspaceID) }]
			});
			if (!this.#current(context)) return blocked;
			this.#library.clampPage();
			if (deleted.length === 0) {
				showToast(m.media_deleted_none(), 'error');
			} else if (remaining.size > 0) {
				showToast(
					m.media_deleted_partial({ deleted: deleted.length, failed: remaining.size }),
					'error'
				);
			} else {
				showToast(
					deleted.length === 1
						? m.media_moved_to_trash_one()
						: m.media_moved_to_trash_many({ count: deleted.length }),
					'success',
					{
						duration: 8000,
						actionLabel: m.common_undo(),
						onAction: () => void this.restore(deleted, true)
					}
				);
			}
		} catch (cause) {
			if (cause instanceof MediaBatchDeletionRejected) {
				if (this.#current(context)) showToast(cause.message, 'error');
			} else {
				this.#fail(context, cause, m.media_delete_failed());
			}
		}
		return blocked;
	}

	async restore(ids: string[], undo = false): Promise<void> {
		const context = this.#capture();
		try {
			for (const id of ids) {
				const { error, response } = await client.POST('/media/{id}/restore', {
					params: { path: { id } }
				});
				if (!settleQueryMutationSession(context.session, response)) return;
				if (error) throw problem(error, response);
			}
			if (!(await this.#refreshLists(context))) return;
			if (!undo) showToast(m.media_trash_restored(), 'success');
		} catch (cause) {
			this.#fail(context, cause, m.media_trash_restore_failed());
		}
	}

	async saveAlt(media: MediaItem, altText: string): Promise<boolean> {
		const context = this.#capture();
		const next = altText.trim();
		try {
			const { error, response } = await client.PATCH('/media/{id}', {
				params: { path: { id: media.id } },
				body: { alt_text: next }
			});
			if (!settleQueryMutationSession(context.session, response)) return false;
			if (error) throw problem(error, response);
			await this.#patchItem(context, media.id, (item) => ({ ...item, alt_text: next }));
			if (!this.#current(context)) return false;
			showToast(m.media_alt_saved(), 'success');
			return true;
		} catch (cause) {
			this.#fail(context, cause, m.media_alt_update_failed());
			return false;
		}
	}

	/** Renames media. Throws so the rename dialog can show the reason in place. */
	async rename(media: MediaItem, filename: string): Promise<void> {
		const context = this.#capture();
		const extension = media.original_filename.match(/\.[^.]+$/u)?.[0] ?? '';
		const next = /\.[^.]+$/u.test(filename) || !extension ? filename : `${filename}${extension}`;
		const { error, response } = await client.PATCH('/media/{id}', {
			params: { path: { id: media.id } },
			body: { original_filename: filename }
		});
		if (!settleQueryMutationSession(context.session, response)) return;
		if (error) throw new Error(toUserMessage(problem(error, response), m.media_rename_failed()));
		await this.#patchItem(context, media.id, (item) => ({ ...item, original_filename: next }));
		if (!this.#current(context)) return;
		if (this.#library.discovery.appliedSearch || this.#library.discovery.sort === 'name') {
			await this.#refreshLists(context);
		}
		if (this.#current(context)) showToast(m.media_renamed(), 'success');
	}

	async retryAnalysis(media: MediaItem): Promise<void> {
		const context = this.#capture();
		try {
			const { error, response } = await client.POST('/media/{id}/analysis/retry', {
				params: { path: { id: media.id } }
			});
			if (!settleQueryMutationSession(context.session, response)) return;
			if (error) throw problem(error, response);
			await this.#patchItem(context, media.id, (item) => ({
				...item,
				processing_status: 'processing',
				processing_progress: 0,
				analysis_status: 'pending',
				analysis_error: ''
			}));
			if (this.#current(context)) showToast(m.media_video_retry_started());
		} catch (cause) {
			this.#fail(context, cause, m.media_video_retry_failed());
		}
	}

	async download(media: MediaItem): Promise<void> {
		try {
			const response = await fetch(getAuthenticatedMediaURL(media.url), { credentials: 'include' });
			if (!response.ok) throw response;
			const objectURL = URL.createObjectURL(await response.blob());
			const link = document.createElement('a');
			link.href = objectURL;
			link.download = mediaFilename(media);
			document.body.appendChild(link);
			link.click();
			link.remove();
			URL.revokeObjectURL(objectURL);
		} catch (cause) {
			showToast(toUserMessage(cause, m.media_download_failed()), 'error');
		}
	}

	async duplicate(media: MediaItem): Promise<void> {
		const context = this.#capture();
		try {
			const response = await fetch(getAuthenticatedMediaURL(media.url), { credentials: 'include' });
			if (!response.ok) throw response;
			const file = new File([await response.blob()], `copy-${mediaFilename(media)}`, {
				type: media.mime_type
			});
			await uploadMediaFile({
				workspaceId: context.workspaceID,
				file,
				source: 'media_copy',
				parentMediaId: media.id,
				altText: media.alt_text,
				tagId: this.#uploadTagID()
			});
			if (!(await this.#refreshLists(context))) return;
			showToast(m.media_duplicated(), 'success');
		} catch (cause) {
			this.#fail(context, cause, m.media_duplicate_failed());
		}
	}

	/**
	 * Replaces an unused file: uploads the new one with the old alt text and
	 * tags, then moves the old one to Trash (restorable for seven days).
	 * Media that posts or designs use keep their files; the caller explains why.
	 */
	async replace(media: MediaItem, file: File): Promise<MediaItem | null> {
		if (!canDeleteMedia(media)) return null;
		const context = this.#capture();
		try {
			const result = await uploadMediaFile({
				workspaceId: context.workspaceID,
				file,
				source: 'upload',
				altText: media.alt_text
			});
			if (!this.#current(context)) return null;
			for (const tagID of media.tags) {
				await updateMediaTagItems(context.workspaceID, tagID, [result.id], 'add');
				if (!this.#current(context)) return null;
			}
			if (media.is_favorite) {
				const { response } = await client.PATCH('/media/{id}/favorite', {
					params: { path: { id: result.id } }
				});
				if (!settleQueryMutationSession(context.session, response)) return null;
			}
			const { error, response } = await client.POST('/media/batch-delete', {
				body: { media_ids: [media.id] }
			});
			if (!settleQueryMutationSession(context.session, response)) return null;
			if (error) throw problem(error, response);
			if (!(await this.#refreshLists(context))) return null;
			showToast(m.media_replaced(), 'success', {
				actionLabel: m.common_undo(),
				onAction: () => void this.#undoReplace(media.id, result.id)
			});
			return this.#library.items.find((item) => item.id === result.id) ?? null;
		} catch (cause) {
			this.#fail(context, cause, m.media_replace_failed());
			return null;
		}
	}

	async #undoReplace(originalID: string, replacementID: string): Promise<void> {
		await this.restore([originalID], true);
		const replacement = this.#library.items.find((item) => item.id === replacementID);
		if (replacement) await this.trash([replacement]);
	}

	/** Opens the composer with these media attached. */
	useInPost(ids: string[]): void {
		const workspaceID = this.#library.workspaceID;
		if (!workspaceID || ids.length === 0) return;
		const query = new URLSearchParams({ workspace_id: workspaceID });
		for (const id of ids.slice(0, MEDIA_POST_LIMIT)) query.append('media_id', id);
		if (!ui.startNewPost()) return;
		void goto(resolveAppPath(`/?${query}`));
	}

	openInImageEditor(media: MediaItem, action = ''): void {
		const query = new URLSearchParams({
			workspace: this.#library.workspaceID,
			source_media: media.id,
			source_name: media.original_filename,
			width: String(media.width || 1080),
			height: String(media.height || 1080)
		});
		if (action) query.set('action', action);
		void goto(resolveAppPath(`/image-editor/new?${query}`));
	}

	openInVideoEditor(media: MediaItem): void {
		const query = new URLSearchParams({
			source: `media:${media.id}`,
			name: media.original_filename
		});
		void goto(resolveAppPath(`/video-editor/new?${query}`));
	}

	/** New uploads join the one tag being viewed, so they stay visible. */
	#uploadTagID(): string | undefined {
		const { tagIDs, untagged } = this.#library.discovery;
		return !untagged && tagIDs.length === 1 ? tagIDs[0] : undefined;
	}

	uploadTagID(): string | undefined {
		return this.#uploadTagID();
	}

	async uploaded(count: number): Promise<void> {
		const context = this.#capture();
		if (!(await this.#refreshLists(context))) return;
		showToast(count === 1 ? m.media_uploaded_one() : m.media_uploaded_many({ count }), 'success');
		soundPreferences.play('success');
	}
}
