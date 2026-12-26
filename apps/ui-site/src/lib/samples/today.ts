import { viewsOn } from './analytics.ts';
import type { Samples } from './api.ts';
import { conversations, waitingComments } from './inbox.ts';
import { notes } from './ideas.ts';
import { byTime, occursAt, publications, resultsOf, sum } from './posts.ts';
import { freeTimes } from './publications.ts';
import { at, dayKey, postID, timezone, type Publication, type Schemas } from './world.ts';

const having = (keep: (post: Publication) => boolean) =>
	[...publications.values()].filter(keep).toSorted(byTime);
const lastWeek = Array.from({ length: 7 }, (_, index) => 6 - index);

function day(ahead: number): Schemas['TodayDay'] {
	const date = dayKey(at(ahead, '12:00'));
	return {
		date,
		starts_at: at(ahead, '00:00'),
		ends_at: at(ahead + 1, '00:00'),
		posts: having((post) => post.status !== 'draft' && dayKey(occursAt(post)) === date),
		free_times: freeTimes(at(ahead, '00:00'), at(ahead + 1, '00:00'))
	};
}

function today(): Schemas['Today'] {
	const failed = having((post) => post.status === 'failed' && !post.failure_dismissed_at);
	const waiting = waitingComments();
	const best = 'handle-question';
	const reached = lastWeek.map(viewsOn);
	const sent = lastWeek.map(
		(ago) =>
			having(
				(post) =>
					Boolean(post.actual_run_at) && dayKey(occursAt(post)) === dayKey(at(-ago, '12:00'))
			).length
	);
	return {
		timezone,
		days: Array.from({ length: 7 }, (_, ahead) => day(ahead)),
		failed: { posts: failed, total: failed.length },
		drafts: having((post) => post.status === 'draft')
			.toReversed()
			.slice(0, 3),
		waiting: { items: waiting.slice(0, 3), total: waiting.length },
		chats: { items: conversations.slice(0, 2), total: 2 },
		notes: notes()
			.slice(0, 3)
			.map(({ id, text, created_at, planned_date }) => ({ id, text, created_at, planned_date })),
		week: {
			sent: { daily: sent, value: sum(sent), previous: 4 },
			reached: {
				daily: reached,
				value: sum(reached),
				previous: sum(lastWeek.map((ago) => viewsOn(ago + 7)))
			},
			answered: { daily: [3, 1, 4, 2, 0, 5, 2], value: 17, previous: 12 },
			best: {
				publication_id: postID(best),
				title: publications.get(postID(best))?.title ?? '',
				platforms: ['instagram', 'threads', 'bluesky', 'mastodon'],
				reached: sum(resultsOf(postID(best)).flatMap(({ views }) => views ?? [])),
				media_id: publications.get(postID(best))?.media?.[0]?.id,
				media_type: 'image'
			}
		}
	};
}

export const todaySamples: Samples = { '/today': { get: today } };
