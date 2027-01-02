/* oxlint-disable anti-slop/no-chained-type-assertions, anti-slop/require-safety-comment-for-type-assertion -- The composer host is a large interface; these tests supply the exact fields image fitting reads, and the API client fixtures the declared prepare-image contract. */
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { client } from '#lib/api/client.ts';
import { ComposerMedia } from './media.svelte';

type Host = ConstructorParameters<typeof ComposerMedia>[0];
type Capability = {
	output_profile: string;
	media: { max_image_size_bytes: number };
	issues: { code: string; media_id: string }[];
};

const account = { id: 'bsky', platform: 'bluesky' };
let post: ReturnType<typeof vi.spyOn>;

function setup(
	overrides: {
		isSubmitting?: boolean;
		composerDestroyed?: boolean;
		imageCaptionsUnavailable?: boolean;
	} = {}
) {
	const resolvedCapabilities = {
		bsky: {
			output_profile: 'bluesky',
			media: { max_image_size_bytes: 2000 },
			issues: [{ code: 'media_size', media_id: 'big' }]
		} as Capability
	};
	const host = {
		composerDestroyed: false,
		isSubmitting: false,
		error: '',
		validationIssues: [],
		selectedWorkspaceId: 'ws',
		saveGeneration: 1,
		saveMutationViewIsCurrent: () => true,
		selectedAccountIds: ['bsky'],
		selectedAccounts: [account],
		requestedOutputProfiles: {},
		formatLockedByAccount: {},
		settingsByAccount: {},
		segmentSettingsByPost: {},
		mediaSettingsByAccount: {},
		resolvedCapabilities,
		posts: [{ key: 'p1', mediaIds: ['big'] }],
		variants: new Map<string, Record<string, { mediaIds: string[] }>>(),
		activeVariantAccountId: 'bsky',
		settingsForAccount: () => ({}),
		getVariantMediaIds: (accountId: string, postKey: string) =>
			host.variants.get(accountId)?.[postKey]?.mediaIds,
		getEditorMediaIdsForPost: (item: { mediaIds: string[] }) => item.mediaIds,
		getEditorContentForPost: () => '',
		scheduleAutoSave: vi.fn(),
		scheduleCapabilityResolve: vi.fn(),
		...overrides
	};
	let media!: ComposerMedia;
	onTestFinished(
		$effect.root(() => {
			media = new ComposerMedia(host as unknown as Host);
		})
	);
	media.mediaMimeTypes = new Map([['big', 'image/jpeg']]);
	media.mediaSizes = new Map([['big', 5000]]);
	vi.spyOn(media, 'hydrateMediaMetadata').mockResolvedValue();
	return { host, media, resolvedCapabilities };
}

beforeEach(() => {
	vi.restoreAllMocks();
	post = vi.spyOn(client, 'POST');
});

it('forgets the image preparation notice when the composer clears its media', () => {
	const cleanup = $effect.root(() => {
		const media = new ComposerMedia({} as Host);
		media.imagePreparationNotice = 'Image fitted for this account. Original kept.';
		media.clearMetadata();
		expect(media.imagePreparationNotice).toBe('');
	});
	cleanup();
});

it('mentions a prepared image only when its quality changed', async () => {
	const optimized = { data: { optimized: true, media: { id: 'same', size: 1000 } } };
	const fitted = { data: { media: { id: 'smaller', size: 900 } } };
	post.mockImplementation((path: string) =>
		Promise.resolve({
			...(path.endsWith('/optimize-image') ? optimized : fitted),
			response: new Response()
		} as never)
	);
	const { host, media } = setup();
	media.mediaMimeTypes = new Map([['big', 'image/png']]);

	expect(await media.prepareNewImageIds(['big'], 'ws')).toEqual(['same']);
	expect(media.imagePreparationNotice).toBe('');

	await media.autoFitNext();
	expect(host.getVariantMediaIds('bsky', 'p1')).toEqual(['same']);
	expect(media.imagePreparationNotice).toBe('');

	const second = setup();
	second.media.mediaMimeTypes = new Map([['big', 'image/png']]);
	second.resolvedCapabilities.bsky.media = { max_image_size_bytes: 950 };
	await second.media.autoFitNext();
	expect(second.host.getVariantMediaIds('bsky', 'p1')).toEqual(['smaller']);
	expect(second.media.imagePreparationNotice).not.toBe('');
});

it('fits an oversized image for its account once, without user interaction', async () => {
	post.mockResolvedValue({
		data: { media: { id: 'small', size: 1000 } },
		response: new Response()
	} as never);
	const { host, media, resolvedCapabilities } = setup();

	await media.autoFitNext();

	expect(post).toHaveBeenCalledTimes(1);
	expect(post.mock.calls[0][0]).toBe('/media/{id}/prepare-image');
	expect(post.mock.calls[0][1]).toMatchObject({
		params: { path: { id: 'big' } },
		body: { account_id: 'bsky', output_profile: 'bluesky' }
	});
	expect(host.getVariantMediaIds('bsky', 'p1')).toEqual(['small']);
	expect(host.posts[0].mediaIds).toEqual(['big']);
	// Capabilities re-resolve afterwards; the fitted copy is not offered again.
	resolvedCapabilities.bsky.issues = [];
	expect(media.nextAutoFit()).toBeNull();
});

it('does not retry a failed fit until the media or limits change', async () => {
	post.mockResolvedValue({
		error: { detail: 'too large' },
		response: new Response()
	} as never);
	const { host, media, resolvedCapabilities } = setup();

	await media.autoFitNext();
	expect(host.error).toContain('too large');
	expect(host.error).toMatch(/^.+: too large$/);
	expect(media.nextAutoFit()).toBeNull();
	await media.autoFitNext();
	expect(post).toHaveBeenCalledTimes(1);
	expect(host.getVariantMediaIds('bsky', 'p1')).toBeUndefined();

	resolvedCapabilities.bsky.media = { max_image_size_bytes: 1500 };
	expect(media.nextAutoFit()).toEqual({ account, mediaId: 'big' });
});

it('does not auto-fit while submitting or after the composer is destroyed', () => {
	expect(setup({ isSubmitting: true }).media.nextAutoFit()).toBeNull();
	expect(setup({ composerDestroyed: true }).media.nextAutoFit()).toBeNull();
});

it('treats a fitted copy as derived from All until the user or All changes it', async () => {
	post.mockResolvedValue({
		data: { media: { id: 'small', size: 1000 } },
		response: new Response()
	} as never);
	const { host, media } = setup();
	host.activeVariantAccountId = null as never;

	await media.autoFitNext();
	expect(media.isFitDerived('bsky', 'p1')).toBe(true);

	// All keeps its media: the fitted copy stays.
	media.releaseStaleFits();
	expect(media.isFitDerived('bsky', 'p1')).toBe(true);

	// All's media changes: the account follows All again instead of keeping a stale crop.
	host.posts = [{ key: 'p1', mediaIds: ['big', 'other'] }];
	media.releaseStaleFits();
	expect(media.isFitDerived('bsky', 'p1')).toBe(false);
	expect(host.variants.get('bsky')?.p1).toMatchObject({
		mediaInherited: true,
		mediaIds: ['big', 'other']
	});
});

it('does not treat a fit of a user-chosen media set as derived', async () => {
	post.mockResolvedValue({
		data: { media: { id: 'small', size: 1000 } },
		response: new Response()
	} as never);
	const { host, media } = setup();
	host.variants.set('bsky', {
		p1: { mediaIds: ['big'], mediaInherited: false } as never
	});

	await media.autoFitNext();

	expect(host.getVariantMediaIds('bsky', 'p1')).toEqual(['small']);
	expect(media.isFitDerived('bsky', 'p1')).toBe(false);
});

it('describes images only where the server can', async () => {
	post.mockResolvedValue({ data: { alt_text: 'A lighthouse' }, response: new Response() } as never);
	const without = setup({ imageCaptionsUnavailable: true });
	await without.media.generateMissingMediaAltText(['big'], 'post');
	expect(post).not.toHaveBeenCalled();

	const { media } = setup();
	await media.generateMissingMediaAltText(['big'], 'post');
	expect(media.mediaAltTexts.get('big')).toBe('A lighthouse');
});

it('tells the server which image descriptions nobody asked for', async () => {
	post.mockResolvedValue({ data: { alt_text: '' }, response: new Response() } as never);
	const { media } = setup();
	await media.generateMissingMediaAltText(['big'], 'post');
	media.retryMediaAltText('big');
	await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
	expect(post.mock.calls[0][1]).toMatchObject({ body: { automatic: true } });
	expect(post.mock.calls[1][1]).not.toMatchObject({ body: { automatic: true } });
});
