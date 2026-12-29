import {
	failedDestinations,
	failureFix,
	type Destination,
	type FailureFix,
	type PostItem
} from './post-item.ts';

/** The fix a failed post leads with, and the destinations it covers. */
export function postFix(
	post: PostItem,
	now: number
): { fix: FailureFix; destinations: Destination[] } | null {
	const order: FailureFix[] = ['reconnect', 'review', 'retry', 'edit', 'wait'];
	const failed = failedDestinations(post);
	for (const fix of order) {
		const destinations = failed.filter((destination) => failureFix(destination, now) === fix);
		if (destinations.length) return { fix, destinations };
	}
	return null;
}

export interface FailureGroup {
	key: string;
	fix: FailureFix;
	platform: string;
	reason: string;
	items: { post: PostItem; destinations: Destination[] }[];
}

/**
 * Posts one press can help together: the same account failed for the same reason. A post that
 * needs editing is always its own case.
 */
export function failureGroups(posts: readonly PostItem[], now: number): FailureGroup[] {
	const groups = new Map<string, FailureGroup>();
	for (const post of posts) {
		for (const destination of failedDestinations(post)) {
			const fix = failureFix(destination, now);
			if (fix === 'edit' || fix === 'wait') continue;
			const cause = destination.delivery?.error_code || destination.error_message || '';
			const key = [destination.social_account_id, fix, cause].join('\n');
			const group = groups.get(key) ?? {
				key,
				fix,
				platform: destination.platform,
				reason: destination.error_message ?? '',
				items: []
			};
			// Destinations for a post arrive together, so only the last entry can match.
			const item = group.items.at(-1);
			if (item?.post.id === post.id) item.destinations.push(destination);
			else group.items.push({ post, destinations: [destination] });
			groups.set(key, group);
		}
	}
	return [...groups.values()].filter((group) => group.items.length > 1);
}
