import { locateStep } from './operations';
import { appendReferencePath } from './reference-path';
import { outputFields, type Reference } from './fields';
import type { Definition, Step, Value, WorkflowData } from './api';
import type { ThemeIconRole } from '@openpost/ui/themes/index';
import { m } from '#lib/paraglide/messages.js';
import { locales, type Locale } from '#lib/paraglide/runtime.js';
const literal = (value: Value['literal']): Value => ({ literal: value });
const reference = (reference: string): Value => ({ reference });
export type NodeCategory = 'triggers' | 'ai' | 'flow' | 'content' | 'tools' | 'data';

type ActionLabel = (inputs?: Record<string, never>, options?: { locale?: Locale }) => string;

// Keep translations lazy. A saved default name may come from any supported locale.
function action(
	category: NodeCategory,
	icon: ThemeIconRole,
	label: ActionLabel,
	description: () => string
) {
	return { category, icon, label, description };
}

export const actions = {
	private_comment_reply: action(
		'content',
		'communications',
		m.workflows_comment_private_node,
		m.workflows_comment_private_node_help
	),
	comment_handoff: action(
		'content',
		'inbox',
		m.workflows_comment_handoff_node,
		m.workflows_comment_handoff_help
	),
	comment_reply: action(
		'content',
		'communications',
		m.workflows_comment_reply,
		m.workflows_comment_reply_help
	),
	http_request: action('tools', 'link', m.workflows_http, m.workflows_http_help),
	code: action('tools', 'code', m.workflows_code, m.workflows_code_help),
	ai_text: action('ai', 'sparkles', m.workflows_ai_text, m.workflows_ai_text_help),
	ai_router: action('ai', 'share', m.workflows_router, m.workflows_router_help),
	ai_decision: action('ai', 'assistant', m.workflows_ai_decision, m.workflows_ai_decision_help),
	set_fields: action('data', 'edit', m.workflows_fields, m.workflows_fields_help),
	text: action('data', 'edit', m.workflows_text, m.workflows_text_help),
	parse_json: action('data', 'code', m.workflows_parse_json, m.workflows_parse_json_help),
	list_filter: action('data', 'filter', m.workflows_list_filter, m.workflows_list_filter_help),
	list_sort: action('data', 'sort', m.workflows_list_sort, m.workflows_list_sort_help),
	list_limit: action('data', 'filter', m.workflows_list_limit, m.workflows_list_limit_help),
	merge: action('data', 'repeat', m.workflows_merge, m.workflows_merge_help),
	date: action('data', 'calendar', m.workflows_date, m.workflows_date_help),
	create_tracked_link: action(
		'content',
		'link',
		m.workflows_link_create,
		m.workflows_link_create_help
	),
	link_report: action(
		'content',
		'analytics',
		m.workflows_link_report,
		m.workflows_link_report_help
	),
	tracking_link: action('data', 'link', m.workflows_tracking_link, m.workflows_tracking_link_help),
	read_feed: action('tools', 'download', m.workflows_read_feed, m.workflows_read_feed_help),
	create_draft: action('content', 'compose', m.common_create_draft, m.workflows_create_draft_help),
	build_draft: action('ai', 'sparkles', m.workflows_build_draft, m.workflows_build_draft_help),
	approval: action('flow', 'check', m.workflows_approval, m.workflows_approval_help),
	schedule: action('content', 'calendar', m.workflows_schedule, m.workflows_schedule_help),
	wait: action('flow', 'time', m.workflows_wait, m.workflows_wait_help),
	condition: action('flow', 'share', m.workflows_condition, m.workflows_condition_help),
	metrics: action('content', 'analytics', m.workflows_metrics, m.workflows_metrics_help),
	reply: action('content', 'communications', m.workflows_reply, m.workflows_reply_step_help)
} satisfies Record<Step['kind'], ReturnType<typeof action>>;

export const sources = {
	comment_received: { icon: 'communications', label: m.workflows_comment_received },
	manual: { icon: 'launch', label: m.workflows_manual },
	interval: { icon: 'time', label: m.workflows_interval },
	github_release: { icon: 'github', label: m.workflows_github },
	rss: { icon: 'download', label: m.workflows_rss },
	publication_created: { icon: 'compose', label: m.workflows_post_created },
	rendition_published: { icon: 'send', label: m.common_post_published },
	rendition_failed: { icon: 'feedback', label: m.workflows_post_failed }
} satisfies Record<Definition['source']['kind'], { icon: ThemeIconRole; label: () => string }>;

/** Name a scheduled trigger's cadence the way people say it, such as "Every week". */
export function intervalLabel(minutes: number): string {
	if (minutes === 10080) return m.workflows_interval_weekly();
	if (minutes === 1440) return m.workflows_interval_daily();
	if (minutes === 60) return m.workflows_interval_hourly();
	if (minutes > 1440 && minutes % 1440 === 0)
		return m.workflows_interval_every_days({ count: minutes / 1440 });
	if (minutes > 60 && minutes % 60 === 0)
		return m.workflows_interval_every_hours({ count: minutes / 60 });
	return m.workflows_interval_every_minutes({ count: minutes });
}

export function sourceLabel(kind: Definition['source']['kind']): string {
	return sources[kind]?.label?.();
}

/**
 * New steps store their kind's label as the name. While a name is still one of
 * those defaults, show the label in the reader's language instead.
 */
const defaultNames = new Map<Step['kind'], Set<string>>();
function isActionKind(kind: string): kind is Step['kind'] {
	return Object.hasOwn(actions, kind);
}
export function stepDisplayName(step: { kind: string; name: string }): string {
	const kind = step.kind;
	if (!isActionKind(kind)) return step.name || kind;
	const { label } = actions[kind];
	let names = defaultNames.get(kind);
	if (!names) {
		names = new Set(locales.map((locale) => label({}, { locale })));
		defaultNames.set(kind, names);
	}
	return !step.name || names.has(step.name) ? label() : step.name;
}

export function actionCatalog() {
	return Object.keys(actions)
		.filter(isActionKind)
		.map((kind) => {
			const { label, description, icon, category } = actions[kind];
			return { kind, label: label(), description: description(), icon, category };
		});
}

const draftInputs = () => ({
	text: literal('{{source.title}}\n\n{{source.body}}\n\n{{source.url}}'),
	account_ids: literal([])
});
const aiInputs = () => ({ text: reference('source.body'), instructions: literal('') });
const commentInputs = () => ({
	engagement_id: reference('source.engagement_id'),
	text: literal(''),
	delivery: literal('review')
});

const defaults = {
	http_request: () => ({
		method: literal('GET'),
		url: literal(''),
		headers: literal({}),
		query: literal({}),
		body: literal(''),
		timeout: literal(20),
		response_format: literal('auto')
	}),
	code: () => ({
		data: reference('source.body'),
		code: literal('return { text: String(input) };')
	}),
	ai_text: aiInputs,
	ai_decision: aiInputs,
	ai_router: () => ({ text: reference('source.body') }),
	set_fields: () => ({ fields: literal({}) }),
	text: () => ({ text: reference('source.body'), operation: literal('trim'), limit: literal(280) }),
	parse_json: () => ({ text: reference('source.body') }),
	list_filter: () => ({
		items: literal([]),
		field: literal('title'),
		operator: literal('contains'),
		right: literal('')
	}),
	list_sort: () => ({
		items: literal([]),
		field: literal('title'),
		direction: literal('ascending')
	}),
	list_limit: () => ({ items: literal([]), limit: literal(5) }),
	merge: () => ({ first: literal({}), second: literal({}) }),
	date: () => ({
		date: reference('source.published_at'),
		format: literal('date'),
		timezone: literal('UTC')
	}),
	create_tracked_link: () => ({ destination: reference('source.url') }),
	link_report: () => ({ days: literal(30) }),
	tracking_link: () => ({
		url: reference('source.url'),
		source: literal('social'),
		medium: literal('organic'),
		campaign: literal('')
	}),
	read_feed: () => ({ url: literal('') }),
	create_draft: draftInputs,
	build_draft: draftInputs,
	wait: () => ({ minutes: literal(60) }),
	schedule: () => ({ minutes: literal(60), publication_id: literal(''), revision: literal(1) }),
	private_comment_reply: commentInputs,
	comment_handoff: () => ({ engagement_id: reference('source.engagement_id') }),
	comment_reply: () => ({ ...commentInputs(), channel: literal('public') }),
	approval: () => ({ publication_id: literal('') }),
	reply: () => ({ rendition_id: reference('source.rendition_id'), text: literal('') }),
	metrics: () => ({ rendition_id: reference('source.rendition_id'), max_age_minutes: literal(60) }),
	condition: () => ({
		left: reference('source.title'),
		operator: literal('contains'),
		right: literal('')
	})
} satisfies Record<Step['kind'], () => Record<string, Value>>;

export function isBranch(kind: Step['kind']) {
	return kind === 'condition' || kind === 'ai_decision' || kind === 'ai_router';
}

function node(
	id: string,
	kind: Step['kind'],
	inputs: Record<string, Value> = defaults[kind]()
): Step {
	const step: Step = { id, kind, name: actions[kind].label(), inputs };
	if (kind === 'ai_router') {
		step.routes = [1, 2].map((n) => ({
			id: 'route_' + n,
			label: m.workflows_route_number({ number: n }),
			description: ''
		}));
		step.fallback = 'skip';
	} else if (isBranch(kind)) {
		step.then = [];
		step.else = [];
	}
	return step;
}

export function newStep(kind: Step['kind'], source?: Definition['source']['kind']): Step {
	const step = node(`step_${crypto.randomUUID().slice(0, 8)}`, kind);
	if (kind === 'create_draft' && source === 'interval') step.inputs.text = literal('');
	return step;
}

export function intervalOptions(current: number) {
	// Older workflows may have a custom interval. Keep it selectable until changed.
	return [...new Set([15, 30, 60, 360, 720, 1440, 10080, current])].map((minutes) => ({
		value: String(minutes),
		label: intervalLabel(minutes)
	}));
}

function scheduleApprovedPost() {
	return node('schedule', 'schedule', {
		publication_id: reference('review.publication_id'),
		revision: reference('review.revision'),
		minutes: literal(60)
	});
}

export function repeatPostDefinition(
	post: { id: string; revision: number },
	intervalMinutes: number
): Definition {
	const draft = node('draft', 'create_draft', {
		source_publication_id: literal(post.id),
		source_revision: literal(post.revision)
	});
	draft.name = m.publication_copy_as_draft();
	return {
		schema: 1,
		source: { kind: 'interval', interval_minutes: intervalMinutes },
		steps: [
			draft,
			node('review', 'approval', { publication_id: reference('draft.id') }),
			scheduleApprovedPost()
		]
	};
}

export function templates(): {
	id: string;
	name: string;
	description: string;
	definition: Definition;
}[] {
	const draft = node('draft', 'create_draft', {
		...draftInputs(),
		title: reference('source.title')
	});
	const approval = node('review', 'approval', { publication_id: reference('draft.id') });
	return [
		...commentTemplates(),
		...filterTemplates(draft, approval),
		{
			id: 'digest',
			name: m.workflows_template_digest(),
			description: m.workflows_template_digest_help(),
			definition: {
				schema: 1,
				source: { kind: 'interval', interval_minutes: 10080 },
				steps: [
					node('feed', 'read_feed', { url: literal('') }),
					node('limit', 'list_limit', { items: reference('feed.items'), limit: literal(5) }),
					node('digest', 'code', {
						data: reference('limit.items'),
						code: literal('return input.map(item => item.title + "\\n" + item.url).join("\\n\\n");')
					}),
					{ ...draft, inputs: { ...draftInputs(), text: reference('digest.data') } },
					approval
				]
			}
		},
		{
			id: 'decision',
			name: m.workflows_template_decision(),
			description: m.workflows_template_decision_help(),
			definition: {
				schema: 1,
				source: { kind: 'github_release', repository: '' },
				steps: [
					{
						...node('decision', 'ai_decision', {
							text: reference('source.body'),
							instructions: literal(m.workflows_default_criteria())
						}),
						then: [draft, approval],
						else: []
					}
				]
			}
		},
		{
			id: 'api',
			name: m.workflows_template_request(),
			description: m.workflows_template_request_help(),
			definition: {
				schema: 1,
				source: { kind: 'manual' },
				steps: [
					node('request', 'http_request', {
						method: literal('GET'),
						url: literal(''),
						timeout: literal(20),
						response_format: literal('json')
					}),
					node('format', 'code', {
						data: reference('request.body'),
						code: literal('return JSON.stringify(input, null, 2);')
					}),
					{ ...draft, inputs: { ...draft.inputs, text: reference('format.data') } },
					approval
				]
			}
		},
		{
			id: 'weekly',
			name: m.workflows_template_weekly(),
			description: m.workflows_template_weekly_help(),
			definition: {
				schema: 1,
				source: { kind: 'interval', interval_minutes: 10080 },
				steps: [
					node('write', 'ai_text', { text: literal(''), instructions: literal('') }),
					{ ...draft, inputs: { ...draftInputs(), text: reference('write.text') } },
					approval
				]
			}
		},
		{
			id: 'github',
			name: m.workflows_release_template(),
			description: m.workflows_release_template_help(),
			definition: {
				schema: 1,
				source: { kind: 'github_release', repository: '' },
				steps: [draft, approval]
			}
		},
		{
			id: 'rss',
			name: m.workflows_feed_template(),
			description: m.workflows_feed_template_help(),
			definition: { schema: 1, source: { kind: 'rss', url: '' }, steps: [draft, approval] }
		},
		{
			id: 'rss-schedule',
			name: m.workflows_schedule_template(),
			description: m.workflows_schedule_template_help(),
			definition: {
				schema: 1,
				source: { kind: 'rss', url: '' },
				steps: [draft, approval, scheduleApprovedPost()]
			}
		},
		{
			id: 'followup',
			name: m.workflows_reply_template(),
			description: m.workflows_reply_template_help(),
			definition: {
				schema: 1,
				source: { kind: 'rendition_published' },
				steps: [node('wait', 'wait'), node('reply', 'reply')]
			}
		}
	];
}
function filterTemplates(draft: Step, approval: Step) {
	return (['rss', 'github_release'] as const).map((kind) => {
		const rss = kind === 'rss';
		const router = node('router', 'ai_router', {
			text: literal('{{source.title}}\n{{source.body}}')
		});
		router.routes = [
			{
				id: 'include',
				label: rss ? m.workflows_route_relevant() : m.workflows_route_significant(),
				description: rss ? m.workflows_route_relevant_help() : m.workflows_route_significant_help(),
				steps: [draft, approval]
			},
			{
				id: 'ignore',
				label: m.workflows_route_ignore(),
				description: rss ? m.workflows_route_off_topic() : m.workflows_route_patch()
			}
		];
		return {
			id: kind + '-filter',
			name: rss ? m.workflows_rss_filter() : m.workflows_release_filter(),
			description: rss ? m.workflows_rss_filter_help() : m.workflows_release_filter_help(),
			definition: {
				schema: 1,
				source: rss ? { kind, url: '' } : { kind, repository: '' },
				steps: [router]
			}
		};
	});
}
export function commentTemplates() {
	const reply = (
		kind: 'comment_reply' | 'private_comment_reply',
		delivery: 'automatic' | 'review',
		id = 'respond',
		text = literal('')
	) =>
		node(id, kind, {
			engagement_id: reference('source.engagement_id'),
			text,
			delivery: literal(delivery)
		});
	const handoff = node('handoff', 'comment_handoff');
	const source: Definition['source'] = {
		kind: 'comment_received',
		account_ids: [],
		keywords: [],
		excluded_keywords: [],
		match_mode: 'word',
		daily_limit: 100,
		top_level_only: true,
		priority: 50,
		post_scope: 'all'
	};
	return [
		{
			id: 'comment-intent',
			name: m.workflows_comment_intent(),
			description: m.workflows_comment_intent_help(),
			definition: {
				schema: 1,
				source: { ...source, daily_limit: 20 },
				steps: [
					{
						...node('router', 'ai_router'),
						fallback: 'review',
						routes: [
							{
								id: 'pricing',
								label: m.workflows_route_pricing(),
								description: m.workflows_route_pricing_help(),
								steps: [reply('comment_reply', 'review')]
							},
							{
								id: 'support',
								label: m.preview_support(),
								description: m.workflows_route_support_help(),
								steps: [handoff]
							},
							{
								id: 'ignore',
								label: m.workflows_route_ignore(),
								description: m.workflows_route_ignore_help()
							}
						]
					}
				]
			}
		},
		{
			id: 'instagram-playbook',
			name: m.workflows_comment_campaign(),
			description: m.workflows_comment_campaign_help(),
			definition: {
				schema: 1,
				source: { ...source, keywords: ['GRIND'], post_scope: 'selected' },
				steps: [
					reply('private_comment_reply', 'automatic', 'private'),
					reply('comment_reply', 'automatic', 'acknowledge', literal('Sent! Check your messages.'))
				]
			}
		},
		{
			id: 'comment-resource',
			name: m.workflows_comment_resource(),
			description: m.workflows_comment_resource_help(),
			definition: { schema: 1, source, steps: [reply('comment_reply', 'automatic')] }
		},
		{
			id: 'comment-ai',
			name: m.workflows_comment_ai(),
			description: m.workflows_comment_ai_help(),
			definition: {
				schema: 1,
				source: { ...source, daily_limit: 20 },
				steps: [
					node('write', 'ai_text'),
					node('answer', 'text', { text: reference('write.text'), operation: literal('trim') }),
					{
						...node('covered', 'condition', {
							left: reference('answer.text'),
							operator: literal('not_equals'),
							right: literal('NEEDS_HUMAN')
						}),
						then: [reply('comment_reply', 'review', 'respond', reference('answer.text'))],
						else: [handoff]
					}
				]
			}
		},
		{
			id: 'comment-review',
			name: m.workflows_comment_pending(),
			description: m.workflows_comment_review_help(),
			definition: { schema: 1, source, steps: [reply('comment_reply', 'review')] }
		},
		{
			id: 'comment-support',
			name: m.workflows_comment_support(),
			description: m.workflows_comment_support_help(),
			definition: {
				schema: 1,
				source: { ...source, keywords: ['help', 'broken', 'support'] },
				steps: [handoff]
			}
		}
	] satisfies { id: string; name: string; description: string; definition: Definition }[];
}

export function findStep(steps: Step[] | null, id: string): Step | undefined {
	return locateStep(steps, id)?.step;
}

export function exampleSource(kind: Definition['source']['kind']): WorkflowData {
	const data: WorkflowData = {
		id: 'sample',
		title: 'A new release',
		body: 'What changed and why it matters.',
		url: 'https://example.com/update',
		published_at: new Date().toISOString()
	};
	if (kind === 'publication_created') {
		data.created_at = data.published_at;
		delete data.published_at;
	}
	if (
		kind === 'publication_created' ||
		kind === 'rendition_published' ||
		kind === 'rendition_failed'
	)
		data.publication_id = 'sample-post';
	if (kind === 'rendition_published' || kind === 'rendition_failed') {
		data.rendition_id = 'sample-variant';
		data.account_id = 'sample-account';
	}
	if (kind === 'comment_received') {
		data.engagement_id = 'sample-comment';
		data.body = 'GRIND please!';
		data.platform = 'instagram';
		data.author_name = 'Sample reader';
	}
	if (kind === 'interval') {
		data.title = 'Scheduled workflow';
		data.body = '';
		data.url = '';
	}
	return data;
}
export function availableReferences(
	steps: Step[],
	selectedID: string,
	sourceData?: WorkflowData[string]
): Reference[] {
	return createAvailableReferences(steps, sourceData)(selectedID);
}

/** Discover source fields and branch-scoped outputs once for a definition. */
export function createAvailableReferences(
	steps: Step[],
	sourceData?: WorkflowData[string]
): (selectedID: string) => Reference[] {
	const sources: Reference[] = (
		sourceData === undefined
			? [
					'title',
					'body',
					'url',
					'published_at',
					'created_at',
					'publication_id',
					'rendition_id',
					'id',
					'account_id'
				]
			: []
	).map((field) => ({
		value: `source.${field}`,
		label: `${m.workflows_source()}: ${field}`
	}));
	/* oxlint-disable anti-slop/no-runtime-typeof, anti-slop/no-object-parameters -- Discover fields in user-authored sample JSON, including nested arrays, without prescribing a source schema. */
	if (sourceData && typeof sourceData === 'object') {
		function observe(data: object, path: string, depth: number) {
			if (depth > 5) return;
			for (const [key, value] of Object.entries(data).slice(0, 200)) {
				const name = appendReferencePath(path, key);
				sources.push({
					value: name,
					label: `${m.workflows_source()}: ${name.slice(6).replace(/^\./, '')}`
				});
				if (value && typeof value === 'object') observe(value, name, depth + 1);
			}
		}
		observe(sourceData, 'source', 0);
	} else
		sources.push({
			value: 'source',
			label: m.workflows_source(),
			dynamic: true
		});
	/* oxlint-enable anti-slop/no-runtime-typeof, anti-slop/no-object-parameters */
	const scopes = new Map<string, Reference[]>();
	function visit(list: Step[], available: Reference[]): void {
		let current = available;
		for (const step of list) {
			if (!scopes.has(step.id)) scopes.set(step.id, current);
			const fields = outputFields(step);
			current = [
				...current,
				...fields.map(({ name, dynamic }) => ({
					value: appendReferencePath(step.id, name),
					label: `${step.name}: ${name}`,
					dynamic
				}))
			];
			visit(step.then ?? [], current);
			visit(step.else ?? [], current);
			for (const route of step.routes ?? []) {
				const path = appendReferencePath(step.id + '.probabilities', route.id);
				current = [...current, { value: path, label: step.name + ': ' + route.label }];
			}
			for (const route of step.routes ?? []) visit(route.steps ?? [], current);
			visit(step.fallback_steps ?? [], current);
		}
	}
	visit(steps, sources);
	return (selectedID) => scopes.get(selectedID) ?? sources;
}
export function runModeLabel(mode: string): string {
	if (mode === 'preview') return m.compose_preview();
	if (mode === 'test') return m.workflows_test_node();
	return m.workflows_live();
}

export function runStateLabel(state: string): string {
	switch (state) {
		case 'queued':
			return m.common_queued();
		case 'running':
			return m.workflows_running();
		case 'waiting':
			return m.common_waiting();
		case 'awaiting_approval':
			return m.workflows_awaiting_approval();
		case 'succeeded':
			return m.common_completed();
		case 'skipped':
			return m.workflows_skipped();
		case 'failed':
			return m.activity_status_failed();
		case 'cancelled':
			return m.common_cancelled();
		default:
			return state;
	}
}
