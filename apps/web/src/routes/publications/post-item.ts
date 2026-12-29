import type { ActivityPublicationBucket } from '@openpost/query-catalog';
import type { SocialAccount } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import { activityBucketForStatus } from '#lib/publication-invalidation.ts';
import { publicationPreviewText } from '#lib/publication-preview.ts';
import {
	destinationState,
	destinationUrl,
	type Destination,
	type SendState
} from '#lib/publications/destination-state.ts';
import { getPlatformKey } from '#lib/utils.ts';

export { failureFix, failureRetryAt, type FailureFix } from '#lib/publications/failure-fix.ts';
export { destinationState, destinationUrl, type Destination, type SendState };

export type Publication = components['schemas']['PublicationResponse'];

export interface PostItem {
	id: string;
	publication: Publication;
	/** The first words, or the name of a post that has none yet. Empty when it has neither. */
	words: string;
	posts: number;
	destinations: Destination[];
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** Keep a bounded label without splitting the last emoji or combining character. */
export function postLabel(words: string, limit: number) {
	if (words.length <= limit) return words;
	const last = graphemes.segment(words).containing(limit - 1);
	return last ? words.slice(0, last.index + last.segment.length) : words;
}

export function postItem(publication: Publication): PostItem {
	const segments = publication.segments ?? [];
	return {
		id: publication.id,
		publication,
		words: publicationPreviewText(publication),
		posts: Math.max(1, segments.length),
		destinations: publication.renditions ?? []
	};
}

export function postBucket(publication: Publication): ActivityPublicationBucket {
	return activityBucketForStatus(publication.status, publication.scheduled_at);
}

export interface PostNetwork {
	key: string;
	platform: string;
	/** Set when the mark alone would not say which account this is. */
	account?: { name: string; avatarUrl: string };
	destinations: Destination[];
}

/**
 * One entry per account, in the order the post was written for. The network's mark is enough
 * unless the workspace has more than one account there.
 */
export function postNetworks(
	destinations: readonly Destination[],
	accounts: readonly Pick<SocialAccount, 'id' | 'platform'>[]
): PostNetwork[] {
	const byAccount = new Map<string, Destination[]>();
	const accountsByNetwork = new Map<string, Set<string>>();
	const count = (platform: string, id: string) => {
		const key = getPlatformKey(platform);
		accountsByNetwork.set(key, (accountsByNetwork.get(key) ?? new Set()).add(id));
	};
	for (const account of accounts) count(account.platform, account.id);
	for (const destination of destinations) {
		count(destination.platform, destination.social_account_id);
		const group = byAccount.get(destination.social_account_id);
		if (group) group.push(destination);
		else byAccount.set(destination.social_account_id, [destination]);
	}
	return [...byAccount].map(([key, group]) => {
		const { platform, account } = group[0];
		const shared = (accountsByNetwork.get(getPlatformKey(platform))?.size ?? 0) > 1;
		return {
			key,
			platform,
			account:
				shared && account
					? { name: account.display_name, avatarUrl: account.avatar_url ?? '' }
					: undefined,
			destinations: group
		};
	});
}

export function failedDestinations(post: PostItem): Destination[] {
	return post.destinations.filter((destination) => destinationState(destination) === 'failed');
}

export function liveDestinations(post: PostItem): Destination[] {
	return post.destinations.filter((destination) => destinationState(destination) === 'live');
}
