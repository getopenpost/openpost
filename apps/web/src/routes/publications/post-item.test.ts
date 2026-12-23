import { describe, expect, it } from 'vitest';
import {
	destinationState,
	failureFix,
	postNetworks,
	type Destination,
	type PostItem
} from './post-item.ts';
import { isGoingOut, nextToGo, scheduleTimeline } from './post-timeline.ts';

const NOW = Date.parse('2026-12-23T10:00:00Z');

function destination(over: Partial<Destination> = {}): Destination {
	return {
		id: 'r',
		publication_id: 'p',
		social_account_id: 'ig-1',
		account: { platform: 'instagram', display_name: '@tejo' },
		target_key: 'instagram',
		platform: 'instagram',
		profile: 'short_text',
		output_profile: 'instagram.feed',
		format_locked: false,
		body: '',
		title: '',
		description: '',
		settings: {},
		status: 'failed',
		error_retryable: false,
		segments: [],
		media: [],
		...over
	};
}

function post(id: string, scheduledAt: string, status = 'scheduled'): PostItem {
	// SAFETY: a fixture with every field the code under test reads.
	return {
		id,
		publication: { id, status, scheduled_at: scheduledAt } as PostItem['publication'],
		words: id,
		posts: 1,
		destinations: []
	};
}

describe('postNetworks', () => {
	it('names an account only when its network has another one', () => {
		const targets = [
			destination({ target_key: 'feed' }),
			destination({ target_key: 'story' }),
			destination({ social_account_id: 'x-1', platform: 'x', account: undefined })
		];
		const alone = postNetworks(targets, [{ id: 'ig-1', platform: 'instagram' }]);
		expect(alone.map((network) => [network.platform, network.destinations.length])).toEqual([
			['instagram', 2],
			['x', 1]
		]);
		expect(alone[0].account).toBeUndefined();

		const shared = postNetworks(targets, [
			{ id: 'ig-1', platform: 'instagram' },
			{ id: 'ig-2', platform: 'instagram' }
		]);
		expect(shared[0].account?.name).toBe('@tejo');
	});
});

describe('failureFix', () => {
	it('waits while a retry is still to come, then offers what can work', () => {
		// SAFETY: a fixture with every field the code under test reads.
		const limited = destination({
			error_retryable: true,
			error_retry_at: '2026-12-23T11:00:00Z',
			error_action: 'retry',
			delivery: { recovery_action: 'retry', state: 'rejected' } as Destination['delivery']
		});
		expect(failureFix(limited, NOW)).toBe('wait');
		expect(failureFix(limited, Date.parse('2026-12-23T12:00:00Z'))).toBe('retry');
		expect(failureFix({ ...limited, error_retryable: false, error_action: 'edit' }, NOW)).toBe(
			'edit'
		);
		// Without a recorded safe outcome the server refuses a retry, so only a copy can work.
		expect(failureFix(destination({ error_action: 'retry' }), NOW)).toBe('edit');
		expect(failureFix(destination({ error_action: 'reconnect' }), NOW)).toBe('reconnect');
	});
});

describe('destinationState', () => {
	it('lets the delivery speak before the stored status', () => {
		// SAFETY: a fixture with every field the code under test reads.
		const state = (delivery: string, status = 'publishing') =>
			destinationState(
				destination({ status, delivery: { state: delivery } as Destination['delivery'] })
			);
		expect([state('queued'), state('processing'), state('live'), state('rejected')]).toEqual([
			'queued',
			'sending',
			'live',
			'failed'
		]);
		expect(destinationState(destination({ status: 'scheduled' }))).toBe('queued');
	});
});

describe('scheduleTimeline', () => {
	it('groups by workspace day and shows the empty days of the coming week', () => {
		// 23:30 UTC on the 24th is already the 25th in Madrid.
		const posts = [post('late', '2026-12-24T23:30:00Z'), post('early', '2026-12-24T08:00:00Z')];
		const days = scheduleTimeline(posts, 'Europe/Madrid', NOW, Infinity);
		expect(days).toHaveLength(7);
		expect(days.map((day) => [day.key, day.posts.map((item) => item.id)]).slice(0, 3)).toEqual([
			['2026-12-23', []],
			['2026-12-24', ['early']],
			['2026-12-25', ['late']]
		]);
		expect(scheduleTimeline(posts, 'Europe/Madrid', NOW, -Infinity)).toHaveLength(2);
	});

	it('leaves out a day that only looks empty because the rest is not loaded', () => {
		const posts = [post('early', '2026-12-24T08:00:00Z'), post('last', '2026-12-26T08:00:00Z')];
		const known = Date.parse('2026-12-26T08:00:00Z');
		expect(scheduleTimeline(posts, 'Europe/Madrid', NOW, known).map((day) => day.key)).toEqual([
			'2026-12-23',
			'2026-12-24',
			'2026-12-25',
			'2026-12-26'
		]);
	});

	it('counts down to the first post still ahead', () => {
		const posts = [
			post('due', '2026-12-23T09:59:00Z'),
			post('later', '2026-12-23T18:00:00Z'),
			post('next', '2026-12-23T12:00:00Z')
		];
		expect(nextToGo(posts, NOW)).toBe('next');
		expect(posts.map((item) => isGoingOut(item, NOW))).toEqual([true, false, false]);
	});
});
