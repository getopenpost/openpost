import type { PublicationReview, Today } from '@openpost/query-catalog';
import type { SocialAccount } from '#lib/api/client.ts';
import { postFix } from '../publications/post-failures.ts';
import { postItem, type PostItem, type Publication } from '../publications/post-item.ts';

export type WaitingPerson = NonNullable<NonNullable<Today['waiting']>['items']>[number];

export type WaitingConversation = NonNullable<NonNullable<Today['chats']>['items']>[number];

/** Why a post for today cannot go out as it is. */
export type BlockReason = 'approval' | 'changes' | 'schedule';

export type Need =
	| { kind: 'failed'; key: string; post: PostItem }
	| { kind: 'account'; key: string; account: SocialAccount; next?: Publication }
	| { kind: 'blocked'; key: string; post: PostItem; reason: BlockReason }
	| { kind: 'review'; key: string; review: PublicationReview }
	| { kind: 'reply'; key: string; person: WaitingPerson }
	| { kind: 'message'; key: string; conversation: WaitingConversation };

const DAY = 86_400_000;

const needsReconnect = (account: SocialAccount) =>
	!account.is_active ||
	(account.publishing_backend === 'zernio' &&
		!account.zernio_managed &&
		!account.capability_checked_at);

/**
 * What only this person can settle. What stops posts comes first, then what others wait for;
 * failures older than a day come last, because nothing gets worse while they wait.
 */
export function needs(input: {
	today: Today;
	accounts: readonly SocialAccount[];
	reviews: readonly PublicationReview[];
	canEdit: boolean;
	canManageAccounts: boolean;
	requiresReview: boolean;
	now: number;
}): Need[] {
	const { today, accounts, reviews, canEdit, now } = input;
	const failed = canEdit
		? (today.failed.posts ?? [])
				.map(postItem)
				// OpenPost sends these again by itself, so nobody owes a fix.
				.filter((post) => postFix(post, now)?.fix !== 'wait')
				.map((post): Need => ({
					kind: 'failed',
					// A second failure of the same post is a new thing to settle.
					key: `failed:${post.id}:${post.publication.updated_at}`,
					post
				}))
		: [];
	const recent = (need: Need) =>
		need.kind === 'failed' &&
		now - Date.parse(need.post.publication.updated_at || need.post.publication.created_at) < DAY;
	const ahead = (today.days?.[0]?.posts ?? []).filter(
		(post) => Date.parse(post.scheduled_at ?? '') > now
	);
	const stopped = input.canManageAccounts
		? accounts.filter(needsReconnect).map((account): Need => ({
				kind: 'account',
				key: `account:${account.id}`,
				account,
				next: ahead.find((post) =>
					post.renditions?.some((rendition) => rendition.social_account_id === account.id)
				)
			}))
		: [];
	const asked = new Set(reviews.map((review) => review.publication_id));
	const blocked = canEdit
		? ahead.flatMap((publication): Need[] => {
				const reason = blockReason(publication, input.requiresReview);
				if (!reason || asked.has(publication.id)) return [];
				return [
					{
						kind: 'blocked',
						key: `blocked:${publication.id}:${reason}`,
						post: postItem(publication),
						reason
					}
				];
			})
		: [];
	return [
		...failed.filter(recent),
		...stopped,
		...blocked,
		...reviews.map((review): Need => ({
			kind: 'review',
			key: `review:${review.id}:${review.epoch}`,
			review
		})),
		...(today.waiting?.items ?? []).map((person): Need => ({
			kind: 'reply',
			key: `reply:${person.id}`,
			person
		})),
		...(today.chats?.items ?? []).map((conversation): Need => ({
			kind: 'message',
			key: `message:${conversation.id}`,
			conversation
		})),
		...failed.filter((need) => !recent(need))
	];
}

function blockReason(publication: Publication, requiresReview: boolean): BlockReason | null {
	const { status, review_state: review } = publication;
	if (status !== 'draft' && status !== 'scheduled') return null;
	if (review === 'changes_requested') return 'changes';
	if (review && review !== 'approved') return 'approval';
	if (requiresReview && review !== 'approved') return 'approval';
	return status === 'draft' ? 'schedule' : null;
}
