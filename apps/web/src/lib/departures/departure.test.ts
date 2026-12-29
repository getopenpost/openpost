import { describe, expect, it } from 'vitest';
import type { components } from '#lib/api/types.js';
import { departurePhase, followInterval, laneStage, liveCount } from './departure.ts';
import { departureHeading } from './departure-heading.ts';

type Publication = components['schemas']['PublicationResponse'];
type Destination = NonNullable<Publication['renditions']>[number];

const now = Date.parse('2026-12-23T10:00:00Z');
const at = (seconds: number) => new Date(now + seconds * 1000).toISOString();
// SAFETY: fixtures with every field the code under test reads.
const network = (status: string, state = '', extra: Partial<Destination> = {}) =>
	({ status, delivery: state ? { state } : undefined, ...extra }) as Destination;
// SAFETY: fixtures with every field the code under test reads.
const post = (status: string, renditions: Destination[] = [], scheduled = at(-20)) =>
	({ id: 'p', status, scheduled_at: scheduled, renditions }) as Publication;
const limited = (seconds: number) =>
	network('failed', 'rejected', { error_retryable: true, error_retry_at: at(seconds) });

describe('where a network stands', () => {
	it('is live only once the network has it', () => {
		expect(laneStage(network('published', 'live'), now)).toBe('live');
		expect(laneStage(network('publishing', 'submitted'), now)).toBe('posting');
		expect(laneStage(network('publishing', 'processing'), now)).toBe('accepted');
	});

	it('says uploading only when there is something to upload', () => {
		// SAFETY: only the media ids are read.
		const media = { segments: [{ media: [{ id: 'm' }] }] } as Partial<Destination>;
		expect(laneStage(network('publishing', '', media), now)).toBe('uploading');
		expect(laneStage(network('publishing'), now)).toBe('posting');
	});

	it('is not failed while OpenPost will try again, nor when that try is due', () => {
		expect(laneStage(limited(90), now)).toBe('retrying');
		expect(laneStage(limited(-5), now)).toBe('waiting');
		expect(laneStage(limited(-600), now)).toBe('failed');
		// A manual retry keeps the old answer until the new one arrives.
		expect(laneStage(network('publishing', 'rejected'), now)).toBe('posting');
	});
});

describe('where a post stands', () => {
	it('settles terminal posts without a destination list', () => {
		expect(departureHeading(post('published'), now)).toBe('Live');
		expect(departurePhase(post('failed'), now)).toBe('attention');
		expect(followInterval(post('failed'), now)).toBe(false);
	});

	const live = network('published', 'live');
	const refused = network('failed', 'rejected');

	it('carries on while one network has refused it', () => {
		const partial = post('publishing', [live, refused, network('scheduled')]);
		expect(departurePhase(partial, now)).toBe('going');
		expect(liveCount(partial, now)).toEqual({ live: 1, total: 3 });
	});

	it('asks for attention once the others are done', () => {
		expect(departurePhase(post('failed', [live, refused]), now)).toBe('attention');
		expect(departurePhase(post('failed', [live, limited(90)]), now)).toBe('retrying');
		expect(departurePhase(post('published', [live, live]), now)).toBe('live');
		expect(departurePhase(post('scheduled', [live], at(1800)), now)).toBe('idle');
	});
});

describe('a post sent right away', () => {
	it('has no planned time and is followed from the queue on', () => {
		// SAFETY: a fixture with every field the code under test reads.
		const queued = {
			id: 'p',
			status: 'scheduled',
			actual_run_at: at(0),
			renditions: [network('scheduled')]
		} as Publication;
		expect(departurePhase(queued, now)).toBe('going');
		expect(followInterval(queued, now)).toBe(1_200);
	});
});

describe('following a post on its way out', () => {
	it('stops asking once the post is settled or still a plan', () => {
		const settled = [network('published', 'live')];
		expect(followInterval(post('published', settled), now)).toBe(false);
		expect(followInterval(post('failed', [network('failed', 'rejected')]), now)).toBe(false);
		expect(followInterval(post('scheduled', [], at(1800)), now)).toBe(false);
	});

	it('asks less the longer it waits', () => {
		const sending = [network('publishing')];
		const fresh = followInterval(post('publishing', sending), now);
		const slow = followInterval(post('publishing', sending, at(-120)), now);
		const stuck = followInterval(post('publishing', sending, at(-7200)), now);
		expect(Number(fresh)).toBeLessThan(Number(slow));
		expect(Number(slow)).toBeLessThan(Number(stuck));
	});

	it('waits for the next try instead of asking until then', () => {
		expect(followInterval(post('failed', [limited(30)]), now)).toBe(31_000);
		expect(followInterval(post('failed', [limited(3600)]), now)).toBe(60_000);
	});
});
