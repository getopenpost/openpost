import { describe, expect, it } from 'vitest';
import { followInterval } from './going-out.svelte.ts';
import type { Publication } from './post-item.ts';

const now = Date.parse('2026-12-23T10:00:00Z');
// SAFETY: a fixture with every field the code under test reads.
const post = (status: string, scheduled_at: string) =>
	({ id: 'p', source_text: '', title: '', status, scheduled_at }) as Publication;

describe('following a post on its way out', () => {
	it('stops asking once the post is settled or still a plan', () => {
		expect(followInterval(post('published', '2026-12-23T09:59:00Z'), now)).toBe(false);
		expect(followInterval(post('failed', '2026-12-23T09:59:00Z'), now)).toBe(false);
		expect(followInterval(post('scheduled', '2026-12-23T10:30:00Z'), now)).toBe(false);
	});

	it('asks more often while it is being sent, and less the longer it waits', () => {
		const sending = followInterval(post('publishing', '2026-12-23T09:59:00Z'), now);
		const queued = followInterval(post('scheduled', '2026-12-23T09:59:00Z'), now);
		const stuck = followInterval(post('scheduled', '2026-12-23T08:00:00Z'), now);
		expect(Number(sending)).toBeLessThan(Number(queued));
		expect(Number(queued)).toBeLessThan(Number(stuck));
	});
});
