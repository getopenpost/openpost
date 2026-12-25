import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImageEditorMediaCache, imageEditorMediaCache } from './media-cache';
import { registerLocalImageEditorMedia, releaseLocalImageEditorMedia } from './local-media-url';
import { clearImageEditorSessionCaches } from './session-caches';
import {
	cachedImageEditorPreview,
	clearImageEditorPreviewCache,
	createImageEditorPreviewQueue
} from './preview-queue';
import { blankImageEditorDocument } from './document';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';

describe('ImageEditorMediaCache', () => {
	const originalCreateObjectURL = URL.createObjectURL;
	const originalRevokeObjectURL = URL.revokeObjectURL;

	afterEach(() => {
		vi.unstubAllGlobals();
		URL.createObjectURL = originalCreateObjectURL;
		URL.revokeObjectURL = originalRevokeObjectURL;
		vi.restoreAllMocks();
	});

	function installFakeImages(dimensions: Record<string, { w: number; h: number }>) {
		let decodeCount = 0;
		class FakeImage {
			decoding = '';
			naturalWidth = 0;
			naturalHeight = 0;
			width = 0;
			height = 0;
			onload: (() => void) | null = null;
			onerror: (() => void) | null = null;
			private _src = '';
			get src() {
				return this._src;
			}
			set src(value: string) {
				this._src = value;
				const size = dimensions[value] ?? { w: 100, h: 100 };
				this.naturalWidth = this.width = size.w;
				this.naturalHeight = this.height = size.h;
			}
			async decode() {
				decodeCount += 1;
				await Promise.resolve();
			}
		}
		vi.stubGlobal('Image', FakeImage);
		return () => decodeCount;
	}

	it('caches decoded blob URLs without fetching and deduplicates concurrent loads', async () => {
		const getDecodeCount = installFakeImages({
			'blob:local-1': { w: 512, h: 512 }
		});
		const fetchSpy = vi.fn();
		vi.stubGlobal('fetch', fetchSpy);

		const cache = new ImageEditorMediaCache(10_000_000, 16);
		const [a, b, c] = await Promise.all([
			cache.load('blob:local-1'),
			cache.load('blob:local-1'),
			cache.load('blob:local-1')
		]);
		expect(a).toBe(b);
		expect(b).toBe(c);
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(getDecodeCount()).toBe(1);

		const d = await cache.load('blob:local-1');
		expect(d).toBe(a);
		expect(getDecodeCount()).toBe(1);
		expect(cache.stats()).toMatchObject({
			hits: 1,
			misses: 1,
			inFlightDedupes: 2,
			entries: 1,
			totalPixels: 512 * 512
		});
	});

	it('evicts least-recently-used entries when pixel budget is exceeded and revokes owned object URLs', async () => {
		let urlCounter = 0;
		const revoked: string[] = [];
		const created: string[] = [];
		URL.createObjectURL = () => {
			const next = `blob:owned-${++urlCounter}`;
			created.push(next);
			return next;
		};
		URL.revokeObjectURL = (url: string) => {
			revoked.push(url);
		};
		installFakeImages({
			'blob:owned-1': { w: 1000, h: 1000 },
			'blob:owned-2': { w: 1000, h: 1000 },
			'blob:owned-3': { w: 1000, h: 1000 }
		});
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({
				ok: true,
				blob: async () => new Blob(['img'])
			}))
		);

		// Budget holds 2 images (2M pixels).
		const cache = new ImageEditorMediaCache(2_000_000, 10);
		await cache.load('/media/1');
		await cache.load('/media/2');
		// Refresh /media/1 so /media/2 becomes least recently used.
		await cache.load('/media/1');
		await cache.load('/media/3');

		expect(revoked).toEqual(['blob:owned-2']);
		expect(cache.stats()).toMatchObject({
			entries: 2,
			evictions: 1,
			totalPixels: 2_000_000
		});

		cache.evict('/media/1');
		expect(revoked).toEqual(['blob:owned-2', 'blob:owned-1']);
		expect(cache.stats().entries).toBe(1);
	});

	it('evicts entries on local media release, clears on workspace reset, and omits URL tokens from errors', async () => {
		let urlCounter = 0;
		URL.createObjectURL = () => `blob:local-release-${++urlCounter}`;
		URL.revokeObjectURL = () => undefined;
		installFakeImages({
			'blob:local-release-1': { w: 128, h: 128 },
			'blob:local-release-2': { w: 128, h: 128 }
		});
		imageEditorMediaCache.clear();

		const localURL = registerLocalImageEditorMedia('local_media_test_evict', new Blob(['a']));
		await imageEditorMediaCache.load(localURL);
		expect(imageEditorMediaCache.stats().entries).toBe(1);
		releaseLocalImageEditorMedia('local_media_test_evict');
		expect(imageEditorMediaCache.stats().entries).toBe(0);

		const secondURL = registerLocalImageEditorMedia('local_media_test_reset', new Blob(['b']));
		await imageEditorMediaCache.load(secondURL);
		expect(imageEditorMediaCache.stats().entries).toBe(1);
		workspaceCtx.reset();
		expect(imageEditorMediaCache.stats().entries).toBe(0);
		releaseLocalImageEditorMedia('local_media_test_reset');

		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({
				ok: false,
				status: 403
			}))
		);
		const isolated = new ImageEditorMediaCache(1_000_000, 8);
		await expect(isolated.load('/media/secret?token=top_secret_token')).rejects.toThrow(
			/Media image fetch failed/
		);
		await expect(isolated.load('/media/secret?token=top_secret_token')).rejects.not.toThrow(
			/top_secret_token/
		);
	});

	it('drops in-flight downloads from older generations on clear and aborts fetch when waiters cancel', async () => {
		let urlCounter = 0;
		const revoked: string[] = [];
		URL.createObjectURL = () => `blob:gen-${++urlCounter}`;
		URL.revokeObjectURL = (url: string) => {
			revoked.push(url);
		};
		installFakeImages({
			'blob:gen-1': { w: 200, h: 200 },
			'blob:gen-2': { w: 200, h: 200 }
		});

		const observedSignals: AbortSignal[] = [];
		let resolveFirstFetch!: () => void;
		let fetchCalls = 0;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_url: string, init?: RequestInit) => {
				fetchCalls += 1;
				if (init?.signal) observedSignals.push(init.signal);
				if (fetchCalls === 1) {
					await new Promise<void>((resolve) => {
						resolveFirstFetch = resolve;
					});
				}
				return {
					ok: true,
					blob: async () => new Blob([`account-${fetchCalls}`])
				};
			})
		);

		const cache = new ImageEditorMediaCache(10_000_000, 16);
		const firstLoad = cache.load('/media/shared-id').catch(() => null);
		// Session/workspace change clears cache while account A's download is in flight.
		cache.clear();
		expect(observedSignals[0]?.aborted).toBe(true);
		resolveFirstFetch();
		await firstLoad;
		// Old download must never repopulate the cache after clear().
		expect(cache.stats().entries).toBe(0);

		// Subsequent load in new session fetches fresh media.
		await cache.load('/media/shared-id');
		expect(fetchCalls).toBe(2);
		expect(cache.stats().entries).toBe(1);

		// Aborting the sole waiter aborts the underlying fetch signal.
		let hungSignal: AbortSignal | undefined;
		vi.stubGlobal(
			'fetch',
			vi.fn(
				(_url: string, init?: RequestInit) =>
					new Promise((_resolve, reject) => {
						hungSignal = init?.signal ?? undefined;
						init?.signal?.addEventListener(
							'abort',
							() => reject(new DOMException('Aborted', 'AbortError')),
							{ once: true }
						);
					})
			)
		);
		const caller = new AbortController();
		const abortedLoad = cache.load('/media/abortable', caller.signal);
		caller.abort();
		await expect(abortedLoad).rejects.toThrow(/aborted/i);
		expect(hungSignal?.aborted).toBe(true);
	});

	it('does not cache stale preview queue results after session clear', async () => {
		clearImageEditorPreviewCache();
		const doc = blankImageEditorDocument({
			key: 'custom',
			name: 'Preview gen',
			default_format: 'png',
			profiles: [],
			width_px: 400,
			height_px: 400
		});
		const page = doc.pages[0];
		let resolveRender!: (blob: Blob) => void;
		const queue = createImageEditorPreviewQueue(
			() =>
				new Promise<Blob>((resolve) => {
					resolveRender = resolve;
				})
		);
		const controller = new AbortController();
		const pending = queue(doc, page, controller.signal, Symbol('preview'));
		// Clear session caches while preview render is in flight.
		clearImageEditorSessionCaches();
		resolveRender(new Blob(['stale'], { type: 'image/webp' }));
		await pending;
		expect(cachedImageEditorPreview(doc, page)).toBeUndefined();
	});
});
