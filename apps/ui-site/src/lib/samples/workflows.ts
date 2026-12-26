import type { Samples } from './api.ts';
import {
	accountOf,
	accounts,
	iso,
	logo,
	minutesAgo,
	now,
	settingsName,
	workspaceID,
	type Schemas
} from './world.ts';

type Step = Schemas['WorkflowStep'];
type Workflow = Schemas['Workflow'];

const step = (id: string, kind: Step['kind'], name: string, inputs: Step['inputs'] = {}): Step => ({
	id,
	kind,
	name,
	inputs
});
const review = step('review', 'approval', 'Wait for Marta', {
	publication_id: { reference: 'draft.id' }
});
const ids = (...platforms: Parameters<typeof accountOf>[0][]) =>
	platforms.map((platform) => accountOf(platform).id);

const workflow = (
	id: string,
	name: string,
	description: string,
	definition: Workflow['definition'],
	lastRun: { state: string; minutes: number } | null,
	enabled = true
): Workflow => ({
	id: `sample-workflow-${id}`,
	workspace_id: workspaceID,
	name,
	description,
	definition,
	enabled,
	revision: 3,
	published_revision: enabled ? 3 : 0,
	created_at: '2026-03-04T10:00:00Z',
	updated_at: minutesAgo(60 * 24 * 6),
	last_checked_at: minutesAgo(11),
	...(lastRun && {
		last_run: {
			id: `sample-run-${id}`,
			state: lastRun.state,
			created_at: minutesAgo(lastRun.minutes)
		}
	})
});

let workflows: Workflow[] = [
	workflow(
		'journal',
		'Journal to social',
		'Drafts a post when the studio journal has a new entry.',
		{
			schema: 1,
			source: { kind: 'rss', url: 'https://littletram.example/journal.xml', interval_minutes: 60 },
			steps: [
				step('write', 'ai_text', 'Write it short', {
					instructions: { literal: 'Two plain sentences and one exact number.' }
				}),
				step('draft', 'create_draft', 'Draft the post', {
					text: { reference: 'write.text' },
					account_ids: { literal: ids('threads', 'bluesky', 'mastodon') }
				}),
				review
			]
		},
		{ state: 'waiting', minutes: 95 }
	),
	workflow(
		'pins',
		'Pin what did well',
		'Turns Instagram posts into Pins.',
		{
			schema: 1,
			source: { kind: 'rendition_published', account_ids: ids('instagram') },
			steps: [
				step('draft', 'create_draft', 'Draft the Pin', {
					text: { reference: 'source.text' },
					account_ids: { literal: ids('pinterest') }
				}),
				review
			]
		},
		{ state: 'completed', minutes: 60 * 26 }
	),
	workflow(
		'hours',
		'Friday studio hours',
		'A reminder of the weekend opening times.',
		{
			schema: 1,
			source: { kind: 'interval', interval_minutes: 10_080 },
			steps: [
				step('draft', 'create_draft', 'Draft the reminder', {
					text: { literal: 'We are open on Saturday from eleven to six.' },
					account_ids: { literal: ids('facebook', 'threads') }
				}),
				review
			]
		},
		{ state: 'completed', minutes: 60 * 24 * 4 }
	),
	workflow(
		'recap',
		'Monthly recap',
		'Not finished yet.',
		{
			schema: 1,
			source: { kind: 'interval', interval_minutes: 43_200 },
			steps: [step('draft', 'create_draft', 'Draft the recap', { text: { literal: '' } })]
		},
		null,
		false
	)
];

const runs = (): Schemas['WorkflowRunSummary'][] =>
	workflows.flatMap((item) => {
		if (!item.last_run) return [];
		const { id, state, created_at } = item.last_run;
		const waiting = state === 'waiting';
		return [
			{
				id,
				workflow_id: item.id,
				workflow_name: item.name,
				workflow_revision: item.revision,
				workspace_id: workspaceID,
				definition: item.definition,
				mode: 'live',
				revision: 1,
				state,
				created_at,
				updated_at: created_at,
				...(waiting && { current_step_id: 'review' }),
				steps: (item.definition.steps ?? []).map(({ id: step_id }) => ({
					step_id,
					state: waiting && step_id === 'review' ? 'waiting' : 'completed'
				}))
			}
		];
	});

function toggle(id: string, enabled: boolean): Workflow {
	workflows = workflows.map((item) =>
		item.id === id ? { ...item, enabled, updated_at: iso(now) } : item
	);
	return workflows.find((item) => item.id === id)!;
}

export const workflowSamples: Samples = {
	'/workflows': {
		get: () => workflows,
		post: async ({ json }) => {
			const {
				$schema: _,
				expected_revision: __,
				...input
			} = await json<Schemas['WorkflowSaveRequest']>();
			const stamp = iso(new Date());
			const added: Workflow = {
				...input,
				id: crypto.randomUUID(),
				workspace_id: workspaceID,
				enabled: false,
				published_revision: 0,
				revision: 1,
				created_at: stamp,
				updated_at: stamp
			};
			workflows = [added, ...workflows];
			return added;
		}
	},
	'/workflows/{id}': { get: ({ params }) => workflows.find(({ id }) => id === params.id)! },
	'/workflows/{id}/publish': { post: ({ params }) => toggle(params.id, true) },
	'/workflows/{id}/pause': { post: ({ params }) => toggle(params.id, false) },
	'/workflow-run-summaries': {
		get: ({ query }) => {
			const id = query.get('workflow_id');
			return runs().filter((run) => !id || run.workflow_id === id);
		}
	},
	'/workflow-connections': { get: [] },
	'/repost-automation': {
		get: {
			workspace_id: workspaceID,
			can_manage: true,
			grants: [],
			executions: [],
			revision: '1',
			supported_platforms: ['threads', 'bluesky', 'mastodon'],
			accounts: accounts.map((account) => ({
				id: account.id,
				platform: account.platform,
				username: account.username,
				avatar_url: logo,
				workspace_id: workspaceID,
				workspace_name: settingsName,
				cross_workspace: false,
				grant_active: false,
				grant_required: false,
				supports_repost: ['threads', 'bluesky', 'mastodon'].includes(account.platform)
			})),
			policies: [
				{
					id: 'sample-repost',
					name: 'Second chance for good posts',
					enabled: true,
					source_account_ids: ids('threads', 'bluesky'),
					target_account_ids: ids('threads', 'bluesky'),
					rule: {
						delay_seconds: 172_800,
						evaluation_window_seconds: 604_800,
						min_likes: 60,
						min_comments: 0,
						min_reposts: 0,
						min_views: 0,
						plateau_checks: 0,
						require_plateau: false,
						threshold_mode: 'any'
					}
				}
			]
		}
	}
};
