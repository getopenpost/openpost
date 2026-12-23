import { describe, expect, it } from 'vitest';
import { failureGroups, postFix } from './post-failures.ts';
import { postItem, type Destination, type Publication } from './post-item.ts';

const now = Date.parse('2026-12-23T10:00:00Z');

function failed(id: string, account: string, overrides: Partial<Destination> = {}) {
	// SAFETY: a fixture with every field the code under test reads.
	return {
		id: `${id}-${account}`,
		social_account_id: account,
		platform: 'linkedin',
		target_key: '',
		status: 'failed',
		error_message: 'LinkedIn is unavailable.',
		delivery: { state: 'failed', recovery_action: 'retry', error_code: 'unavailable' },
		...overrides
	} as Destination;
}
// SAFETY: a fixture with every field the code under test reads.
const post = (id: string, renditions: Destination[]) =>
	postItem({ id, source_text: id, title: '', status: 'failed', renditions } as Publication);

describe('failed posts', () => {
	it('groups posts one retry helps together', () => {
		const groups = failureGroups(
			[post('a', [failed('a', 'one')]), post('b', [failed('b', 'one')])],
			now
		);
		expect(groups).toHaveLength(1);
		expect(groups[0].fix).toBe('retry');
		expect(groups[0].items.map((item) => item.post.id)).toEqual(['a', 'b']);
	});

	it('keeps other accounts, other causes and posts to edit apart', () => {
		const edit = { error_action: 'edit' } as const;
		expect(
			failureGroups(
				[
					post('a', [failed('a', 'one')]),
					post('b', [failed('b', 'two')]),
					post('c', [failed('c', 'three', edit)]),
					post('d', [failed('d', 'three', edit)])
				],
				now
			)
		).toEqual([]);
	});

	it('leads with a reconnect, and offers nothing to press while OpenPost waits', () => {
		const waiting = failed('a', 'one', {
			error_retryable: true,
			error_retry_at: '2026-12-23T11:00:00Z'
		});
		expect(postFix(post('a', [waiting]), now)?.fix).toBe('wait');
		const reconnect = failed('a', 'two', { error_action: 'reconnect' });
		expect(postFix(post('a', [waiting, reconnect]), now)?.fix).toBe('reconnect');
	});
});
