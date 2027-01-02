import type { Samples } from './api.ts';
import {
	accountOf,
	accounts,
	iso,
	minutesAgo,
	workspaceID,
	type Platform,
	type Schemas
} from './world.ts';

type Rule = Schemas['CrosspostRule'];
type Item = Schemas['CrosspostItem'];

const id = (platform: Platform) => accountOf(platform).id;
const watched: readonly Platform[] = ['threads', 'bluesky', 'mastodon'];

const origins: Schemas['CrosspostOrigin'][] = accounts.map(({ id: account_id, platform }) =>
	watched.includes(platform)
		? {
				account_id,
				available: true,
				metered: false,
				review_required: false,
				typical: 'minutes',
				note:
					platform === 'threads'
						? 'Threads doesn’t say whether your profile is public. Choose Ask me first if it’s private.'
						: undefined
			}
		: {
				account_id,
				available: false,
				metered: false,
				review_required: false,
				unavailable: 'Posts made in this network’s own app cannot be read yet.'
			}
);

const rule = (origin: Platform, destinations: Platform[], fields: Partial<Rule> = {}): Rule => ({
	id: `sample-copies-${origin}`,
	workspace_id: workspaceID,
	origin_account_id: id(origin),
	destination_account_ids: destinations.map(id),
	enabled: true,
	ask_first: false,
	delay_minutes: 10,
	state: 'watching',
	last_checked_at: minutesAgo(3),
	enabled_at: minutesAgo(60 * 24 * 12),
	revision: 1,
	created_at: minutesAgo(60 * 24 * 12),
	updated_at: minutesAgo(60 * 24 * 12),
	...fields
});

let rules: Rule[] = [
	rule('bluesky', ['threads', 'mastodon', 'facebook']),
	rule('mastodon', ['bluesky'], {
		enabled: false,
		ask_first: true,
		state: 'off',
		last_checked_at: undefined
	})
];

const item = (
	key: string,
	text: string,
	minutes: number,
	fields: Pick<Item, 'state' | 'destinations'> & Partial<Item>
): Item => ({
	id: `sample-copy-${key}`,
	rule_id: 'sample-copies-bluesky',
	origin_account_id: id('bluesky'),
	text,
	source_url: `https://bsky.app/profile/littletram.example/post/${key}`,
	posted_at: minutesAgo(minutes),
	parts: 1,
	...fields
});

const live = (platform: Platform): Schemas['CrosspostItemDestination'] => ({
	account_id: id(platform),
	state: 'copied',
	url: accountOf(platform).address
});

const items: Item[] = [
	item(
		'kiln',
		'The kiln is open and nothing cracked. Four moss planters are on the table now.',
		4,
		{
			state: 'scheduled',
			destinations: (['threads', 'mastodon', 'facebook'] as const).map((platform) => ({
				account_id: id(platform),
				state: 'scheduled'
			}))
		}
	),
	item('glaze', 'Testing a new glaze this week. Here is what went wrong, in order.', 60 * 5, {
		state: 'partly',
		parts: 4,
		destinations: [
			live('threads'),
			live('mastodon'),
			{
				account_id: id('facebook'),
				state: 'skipped',
				reason: 'This page takes up to 10 pictures, and the thread has 12.'
			}
		]
	}),
	item('hours', 'Open on Saturday from eleven to six.', 60 * 28, {
		state: 'copied',
		destinations: [live('threads'), live('mastodon'), live('facebook')]
	}),
	item('poll', 'Which one should we make again?', 60 * 52, {
		state: 'skipped',
		reason: 'Polls are not copied, because votes cannot be shared.',
		destinations: []
	})
];

const save = (saved: Rule): Rule => {
	rules = rules.some((listed) => listed.id === saved.id)
		? rules.map((listed) => (listed.id === saved.id ? saved : listed))
		: [...rules, saved];
	return saved;
};
const stateOf = (enabled: boolean) => (enabled ? 'watching' : 'off');

export const copySamples: Samples = {
	'/crosspost-rules': {
		get: () => ({ rules, origins }),
		post: async ({ json }) => {
			const {
				$schema: _,
				workspace_id: __,
				...input
			} = await json<Schemas['CreateCrosspostRuleInputBody']>();
			const stamp = iso(new Date());
			return save({
				...input,
				id: crypto.randomUUID(),
				workspace_id: workspaceID,
				state: stateOf(input.enabled),
				revision: 1,
				created_at: stamp,
				updated_at: stamp
			});
		}
	},
	'/crosspost-rules/{rule_id}': {
		put: async ({ params, json }) => {
			const {
				$schema: _,
				workspace_id: __,
				expected_revision,
				...input
			} = await json<Schemas['UpdateCrosspostRuleInputBody']>();
			return save({
				...rules.find((listed) => listed.id === params.rule_id)!,
				...input,
				state: stateOf(input.enabled),
				revision: expected_revision + 1,
				updated_at: iso(new Date())
			});
		},
		delete: ({ params }) => {
			rules = rules.filter((listed) => listed.id !== params.rule_id);
			return null;
		}
	},
	'/crosspost-rules/{rule_id}/check': {
		post: ({ params }) =>
			save({
				...rules.find((listed) => listed.id === params.rule_id)!,
				last_checked_at: iso(new Date())
			})
	},
	'/crosspost-items': { get: () => ({ items }) },
	'/crosspost-items/{item_id}/draft': { post: { publication_id: 'sample-post-moss-restock' } }
};
