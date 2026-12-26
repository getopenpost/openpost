import type { Samples } from './api.ts';
import { byTime, change, occursAt, postOf, publications, write } from './posts.ts';
import { at, dayKey, now, timezone, workspaceID, type Publication, type Schemas } from './world.ts';

/** The studio's usual posting times. */
const slots = [
	{ day: 1, hour: 9, minute: 30 },
	{ day: 2, hour: 12, minute: 15 },
	{ day: 3, hour: 18, minute: 30 },
	{ day: 4, hour: 18, minute: 30 },
	{ day: 5, hour: 12, minute: 15 },
	{ day: 6, hour: 11, minute: 0 },
	{ day: 0, hour: 18, minute: 30 }
];

/** Usual times nobody has planned a post for yet. */
export function freeTimes(from: string, to: string): Schemas['FreePostingTime'][] {
	const taken = new Set([...publications.values()].map((post) => dayKey(occursAt(post))));
	return Array.from({ length: 60 }, (_, ahead) => {
		const weekday = new Date(at(ahead, '12:00')).getDay();
		const { hour, minute } = slots.find(({ day }) => day === weekday)!;
		const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
		return { at: at(ahead, time), date: dayKey(at(ahead, time)), time };
	}).filter(
		(slot) =>
			Date.parse(slot.at) > +now &&
			Date.parse(slot.at) >= Date.parse(from) &&
			Date.parse(slot.at) < Date.parse(to) &&
			!taken.has(slot.date)
	);
}

function find(query: URLSearchParams): Publication[] {
	const [status, bucket, platform, account, profile] = [
		'status',
		'activity_bucket',
		'platform',
		'social_account_id',
		'content_profile'
	].map((name) => query.get(name) ?? '');
	const words = (query.get('search') ?? '').toLowerCase();
	const [from, before] = ['calendar_from', 'calendar_before'].map((name) => query.get(name));
	const statuses = (status || bucket).split(',').filter(Boolean);
	return [...publications.values()].filter((post) => {
		const when = Date.parse(occursAt(post));
		return (
			(statuses.length === 0 || statuses.includes(post.status)) &&
			(!platform || post.renditions?.some((item) => item.platform === platform)) &&
			(!account || post.renditions?.some((item) => item.social_account_id === account)) &&
			(!profile || post.content_profile === profile) &&
			(!words || `${post.title} ${post.source_text}`.toLowerCase().includes(words)) &&
			(!(from || before) || post.status !== 'draft') &&
			(!from || when >= Date.parse(from)) &&
			(!before || when < Date.parse(before))
		);
	});
}

function list(query: URLSearchParams): Publication[] {
	const found = find(query).toSorted(byTime);
	const ordered = query.get('calendar_order') === 'true' ? found : found.toReversed();
	const offset = Number(query.get('offset') ?? query.get('cursor')) || 0;
	return ordered.slice(offset, offset + (Number(query.get('limit')) || 50));
}

export const publicationSamples: Samples = {
	'/publications': {
		get: ({ query }) => list(query),
		post: async ({ json }) => {
			const body = (await json()) as Schemas['CreatePublicationBody'];
			return write(`sample-post-${crypto.randomUUID()}`, body);
		}
	},
	'/publications/{id}': {
		get: ({ params }) => postOf(params.id),
		put: async ({ params, json }) =>
			write(params.id, (await json()) as Schemas['PublicationUpdateBody'])
	},
	'/publications/{id}/schedule': {
		post: ({ params }) => {
			const post = change(params.id, { status: 'scheduled' });
			return { message: 'Scheduled', publication_id: post.id, revision: post.revision };
		}
	},
	'/publications/{id}/events': {
		get: ({ params }) => {
			const post = postOf(params.id);
			const event = (type: string, created_at: string, status: string) => ({
				id: `${post.id}-${type}`,
				publication_id: post.id,
				workspace_id: workspaceID,
				actor: { kind: 'user' as const, name: 'Marta Reis', origin: 'web' },
				type,
				status,
				created_at,
				summary: '',
				superseded: false
			});
			return [event('publication.created', post.created_at, 'draft')];
		}
	},
	'/publications/{id}/reviews': { get: [] },
	'/publication-reviews': { get: { has_more: false, items: [] } },
	'/review-links': { get: [] },
	'/posting-schedules': {
		get: slots.map(({ day, hour, minute }) => ({
			id: `sample-slot-${day}`,
			workspace_id: workspaceID,
			created_at: '2026-01-14T10:00:00Z',
			is_active: true,
			day_of_week: day,
			local_day_of_week: day,
			local_hour: hour,
			local_minute: minute,
			utc_hour: hour,
			utc_minute: minute
		}))
	},
	'/posting-schedules/free-times': {
		get: ({ query }) => ({
			timezone,
			times: freeTimes(query.get('from') ?? at(0, '00:00'), query.get('to') ?? at(7, '00:00'))
		})
	},
	'/jobs': { get: [] }
};
