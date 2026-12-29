import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { client, type SocialAccount } from '#lib/api/client.ts';
import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
import type { PostItem } from './draft-utils';
import { ComposerCapabilityResolver } from './capability-resolver.svelte';

type Host = ConstructorParameters<typeof ComposerCapabilityResolver>[0];

const account: SocialAccount = {
	id: 'x-1',
	slug: 'x-1',
	platform: 'x',
	account_id: 'x-1',
	account_username: 'x-1',
	account_avatar_url: '',
	instance_url: '',
	is_active: true,
	thread_replies_supported: true,
	messaging_supported: false,
	messages_enabled: false,
	grant_destination_count: 1,
	shared_grant: false
};

let postMock: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	postMock = vi.spyOn(client, 'POST').mockReset();
	postMock.mockResolvedValue({
		data: {
			accounts: [
				{
					account_id: account.id,
					provider: 'x',
					output_profile: 'x.post',
					compatible: true,
					issues: [],
					settings: []
				}
			]
		},
		response: new Response(null, { status: 200 })
	});
});

function setup(settings: ReturnType<Host['visibleSettings']> = []) {
	let posts = $state<PostItem[]>([{ key: 'p1', content: 'Hello', mediaIds: [] }]);
	const host: Host = {
		selectedWorkspaceId: 'ws-1',
		validationIssues: [],
		selectedAccountIds: [account.id],
		selectedAccounts: [account],
		textComposerMode: 'post',
		requestedOutputProfiles: {},
		linkUrl: '',
		get posts() {
			return posts;
		},
		settingsByAccount: {},
		attachmentRequirements: {},
		mediaAltTexts: new Map(),
		mediaAltTextForAccount: () => '',
		settingsAccountId: '',
		settingsDialogOpen: false,
		settingsForAccount: () => ({}),
		visibleSettings: () => settings,
		destinationSettingsForAccount: () => ({}),
		pollProjection: (post) => ({ body: post.content, settings: {} }),
		getVariantMediaIds: () => null,
		accountNeedsOwnSegmentCopy: () => false,
		refreshSavedTextCardPreviews: vi.fn()
	};
	let resolver!: ComposerCapabilityResolver;
	onTestFinished(
		$effect.root(() => {
			resolver = new ComposerCapabilityResolver(host);
		})
	);
	return {
		resolver,
		edit(change: Partial<PostItem>) {
			posts = [{ ...posts[0], ...change }];
		}
	};
}

describe('ComposerCapabilityResolver', () => {
	it('ignores a failed check for a superseded segment', async () => {
		const { resolver, edit } = setup();
		onTestFinished(resolver.dispose);
		const answer = Promise.withResolvers<never>();
		postMock.mockReturnValueOnce(answer.promise);
		const running = resolver.resolveCapabilities();
		edit({ key: 'p2', content: 'Different segment' });
		answer.reject(new TypeError('Network unavailable'));
		await running;
		expect(resolver.resolveFailure).toBe('');
		expect(resolver.capabilityResolveError).toBe('');
	});

	it('keeps new destination choices when an earlier workspace session finishes last', async () => {
		const { resolver } = setup([
			{
				key: 'board',
				label: 'Board',
				group: 'distribution',
				scope: 'destination',
				required: true,
				type: 'string',
				control: 'select',
				message_key: 'board',
				options_source: 'boards'
			}
		]);
		const slow = Promise.withResolvers<{ options: { label: string; value: string }[] }>();
		const latest = [{ label: 'Art', value: 'art' }];
		const load = vi
			.spyOn(schedulingQueryAPI, 'getPublishingOptions')
			.mockReturnValueOnce(slow.promise)
			.mockResolvedValueOnce({ options: latest });
		onTestFinished(() => load.mockRestore());
		const previous = resolver.loadDestinationOptions(account, false, 'boards', 'old');
		await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
		resolver.resetForWorkspaceChange();
		await resolver.loadDestinationOptions(account, false, 'boards', 'art');
		slow.resolve({ options: [{ label: 'Old board', value: 'old' }] });
		await previous;
		expect(resolver.destinationOptionsByAccount[account.id].boards).toEqual(latest);
	});

	it('keeps the last answer usable while someone writes, but never calls it current', async () => {
		const { resolver, edit } = setup();
		await resolver.resolveCapabilities();
		expect(resolver.capabilityReadinessCurrent).toBe(true);

		// Any text can cross a limit only the server knows.
		edit({ content: 'Hello there' });
		expect(resolver.capabilityReadinessCurrent).toBe(false);
		expect(resolver.capabilityReadinessKnown).toBe(true);

		edit({ mediaIds: ['media-1'] });
		expect(resolver.capabilityReadinessKnown).toBe(false);

		await resolver.resolveCapabilities();
		expect(resolver.capabilityReadinessCurrent).toBe(true);
		expect(resolver.capabilityReadinessKnown).toBe(true);
	});

	it('asks again for the same post, because its media or account may have changed', async () => {
		const { resolver } = setup();
		await resolver.resolveCapabilities();
		await resolver.resolveCapabilitiesCurrent();
		expect(postMock).toHaveBeenCalledTimes(2);
	});
});
