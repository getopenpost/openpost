import { newStep, repeatPostDefinition, templates } from './catalog';
import { describe, expect, it } from 'vitest';
import type { Definition, Step } from './api';
import { neighbours, workflowGraph, type GraphRun } from './graph';
import { duplicateStep } from './operations';
import { referenceLabel } from './reference-path';
import { workflowIssues } from './validation';
import type { SocialAccount } from '#lib/api/client.ts';
import { AI_SETUP_URL, describeRunError, workflowReadiness } from './readiness';

it('repeats a saved revision and schedules only the approved copy', () => {
	const definition = repeatPostDefinition({ id: 'launch', revision: 7 }, 1440);
	expect(definition.source).toEqual({ kind: 'interval', interval_minutes: 1440 });
	expect(workflowIssues(definition)).toEqual([]);
	expect(definition.steps).toHaveLength(3);
	const [copy, review, schedule] = definition.steps!;
	expect(copy).toMatchObject({
		kind: 'create_draft',
		inputs: { source_publication_id: { literal: 'launch' }, source_revision: { literal: 7 } }
	});
	expect(review).toMatchObject({
		kind: 'approval',
		inputs: { publication_id: { reference: copy.id + '.id' } }
	});
	expect(schedule).toMatchObject({
		kind: 'schedule',
		inputs: {
			publication_id: { reference: review.id + '.publication_id' },
			revision: { reference: review.id + '.revision' },
			minutes: { literal: 60 }
		}
	});
});

describe('workflow graph', () => {
	const definition: Definition = {
		schema: 1,
		source: { kind: 'manual' },
		steps: [
			{
				id: 'decision',
				name: 'Choose branch',
				kind: 'condition',
				inputs: {},
				then: [{ id: 'draft', name: 'Draft', kind: 'create_draft', inputs: {} }],
				else: [
					{ id: 'prepare', name: 'Prepare', kind: 'text', inputs: {} },
					{ id: 'alternative', name: 'Alternative', kind: 'create_draft', inputs: {} }
				]
			},
			{ id: 'review', name: 'Review', kind: 'approval', inputs: {} }
		]
	};

	describe('workflow diagram', () => {
		it('shows a scheduled trigger cadence on its node', () => {
			const cadence = (interval_minutes: number) =>
				workflowGraph({
					schema: 1,
					source: { kind: 'interval', interval_minutes },
					steps: []
				}).nodes.find((node) => node.id === 'source')?.description;
			expect(cadence(10080)).toBe('Every week');
			expect(cadence(1440)).toBe('Every day');
			expect(cadence(360)).toBe('Every 6 hours');
			expect(cadence(45)).toBe('Every 45 minutes');
		});

		it('joins both branches before the next step and separates their rows', () => {
			const graph = workflowGraph(definition);
			const node = (id: string) => graph.nodes.find((candidate) => candidate.id === id)!;
			expect(graph.edges.map(({ source, target, port }) => ({ source, target, port }))).toEqual([
				{ source: 'source', target: 'decision', port: 'after' },
				{ source: 'decision', target: 'draft', port: 'then' },
				{ source: 'decision', target: 'prepare', port: 'else' },
				{ source: 'prepare', target: 'alternative', port: 'after' },
				{ source: 'draft', target: 'review', port: 'after' },
				{ source: 'alternative', target: 'review', port: 'after' }
			]);
			expect(node('draft').x).toBe(node('prepare').x);
			expect(node('draft').y).toBeLessThan(node('decision').y);
			expect(node('prepare').y).toBeGreaterThan(node('decision').y);
			expect(node('review').x).toBeGreaterThan(node('alternative').x);
			expect(node('review').y).toBe(node('decision').y);
		});

		it('preserves step outcomes and editor issues on their respective nodes', () => {
			const run: GraphRun = {
				source: {},
				steps: [
					{ step_id: 'decision', state: 'succeeded' },
					{ step_id: 'draft', state: 'failed' }
				]
			};
			expect(
				workflowGraph(definition, run).nodes.find((node) => node.id === 'draft')!.issues
			).toBeGreaterThan(0);
			const graph = workflowGraph(definition, run, [
				{ node: 'source', field: 'url', message: 'Source missing' },
				{ node: 'draft', field: 'text', message: 'Text missing' },
				{ node: 'draft', field: 'destinations', message: 'Destination missing' }
			]);
			expect(graph.nodes.map(({ id, state, issues }) => ({ id, state, issues }))).toEqual([
				{ id: 'source', state: 'succeeded', issues: 1 },
				{ id: 'decision', state: 'succeeded', issues: 0 },
				{ id: 'draft', state: 'failed', issues: 2 },
				{ id: 'prepare', state: undefined, issues: 0 },
				{ id: 'alternative', state: undefined, issues: 0 },
				{ id: 'review', state: undefined, issues: 0 }
			]);
		});
	});
});

describe('workflow branch duplication', () => {
	it('remaps copied bindings and keeps upstream references and JavaScript intact', () => {
		const original: Step = {
			id: 'decision',
			kind: 'condition',
			name: 'Check',
			inputs: { left: { reference: 'source.body' } },
			then: [
				{
					id: 'draft',
					kind: 'create_draft',
					name: 'Draft',
					inputs: {
						text: { literal: '{{source.body}} {{decision.matched}} {{decision["matched.value"]}}' }
					}
				},
				{
					id: 'review',
					kind: 'approval',
					name: 'Review',
					inputs: { publication_id: { reference: 'draft.id' } }
				},
				{
					id: 'code',
					kind: 'code',
					name: 'Code',
					inputs: {
						data: { literal: { list: ['{{draft.id}}'] } },
						code: { literal: 'return "{{draft.id}}";' }
					}
				}
			],
			else: []
		};
		const snapshot = JSON.stringify(original);
		const copy = duplicateStep(original);
		const [draft, review, code] = copy.then!;
		expect(new Set([copy.id, draft.id, review.id, code.id]).size).toBe(4);
		expect([copy.id, draft.id, review.id, code.id]).not.toContain('draft');
		// Every authored ID must be reallocated; set uniqueness alone would still
		// pass if one old ID survived alongside three new ones.
		expect(copy.id).not.toBe(original.id);
		expect(draft.id).not.toBe(original.then![0].id);
		expect(review.id).not.toBe(original.then![1].id);
		expect(code.id).not.toBe(original.then![2].id);
		expect(copy.inputs!.left.reference).toBe('source.body');
		expect(draft.inputs!.text.literal).toBe(
			`{{source.body}} {{${copy.id}.matched}} {{${copy.id}["matched.value"]}}`
		);
		expect(review.inputs!.publication_id.reference).toBe(`${draft.id}.id`);
		expect(code.inputs!.data.literal).toEqual({ list: [`{{${draft.id}.id}}`] });
		expect(code.inputs!.code.literal).toBe('return "{{draft.id}}";');
		expect(JSON.stringify(original)).toBe(snapshot);
	});
});

describe('definition validation', () => {
	function textStep(id: string, reference: string): Step {
		return {
			id,
			kind: 'text',
			name: id,
			inputs: { text: { reference }, operation: { literal: 'trim' } }
		};
	}

	it('validates each node against its preceding outputs and its own branch scope', () => {
		const definition: Definition = {
			schema: 1,
			source: { kind: 'manual' },
			steps: [
				textStep('prepare', 'source["release.title"]'),
				{
					id: 'gate',
					kind: 'condition',
					name: 'Gate',
					inputs: {
						left: { reference: 'prepare.text' },
						operator: { literal: 'contains' },
						right: { literal: 'Release' }
					},
					then: [textStep('inside', 'gate.matched'), textStep('follow', 'inside.text')],
					else: [textStep('opposite', 'inside.text')]
				},
				textStep('after', 'inside.text'),
				textStep('self', 'self.text'),
				textStep('nested', 'source.release.title')
			]
		};
		const issues = workflowIssues(definition, { 'release.title': 'Release' });
		expect(issues.map(({ node, field }) => ({ node, field }))).toEqual([
			{ node: 'opposite', field: 'text' },
			{ node: 'after', field: 'text' },
			{ node: 'self', field: 'text' },
			{ node: 'nested', field: 'text' }
		]);
	});

	it('refreshes discovered source fields when the sample changes', () => {
		const definition: Definition = {
			schema: 1,
			source: { kind: 'manual' },
			steps: [textStep('first', 'source.title')]
		};
		expect(workflowIssues(definition, { title: 'Release' })).toEqual([]);
		expect(
			workflowIssues(definition, { body: 'Release' }).map(({ node, field }) => ({
				node,
				field
			}))
		).toEqual([{ node: 'first', field: 'text' }]);
	});

	it('requires a destination for both draft steps', () => {
		const draft = (id: string, kind: Step['kind'], inputs: Step['inputs']): Step => ({
			id,
			kind,
			name: id,
			inputs: { text: { literal: 'Launch notes' }, ...inputs }
		});
		const definition: Definition = {
			schema: 1,
			source: { kind: 'manual' },
			steps: [
				draft('empty', 'create_draft', { account_ids: { literal: [] } }),
				draft('blank', 'create_draft', { account_ids: { literal: [' '] } }),
				draft('built', 'build_draft', {}),
				draft('accounts', 'create_draft', { account_ids: { literal: ['account-1'] } }),
				draft('set', 'create_draft', { social_set_id: { literal: 'set-1' } }),
				draft('referenced', 'create_draft', { account_ids: { reference: 'source.accounts' } })
			]
		};
		const issues = workflowIssues(definition, { accounts: ['account-1'] }).filter(
			({ field }) => field === 'account_ids'
		);
		expect(issues.map(({ node }) => node)).toEqual(['empty', 'blank', 'built']);
	});
});

describe('connection readiness', () => {
	const step = (id: string, kind: Step['kind'], accounts: string[] = []): Step => ({
		id,
		kind,
		name: id,
		inputs: { account_ids: { literal: accounts } }
	});
	// SAFETY: readiness reads only `id` and `is_active` from an account.
	const account = (id: string, active: boolean) => ({ id, is_active: active }) as SocialAccount;

	describe('workflow readiness', () => {
		const definition: Definition = {
			schema: 1,
			source: { kind: 'rss', url: 'https://example.com/feed' },
			steps: [
				{
					...step('decide', 'ai_decision'),
					then: [step('build', 'build_draft', ['x', 'gone'])],
					else: [step('draft', 'create_draft', ['linkedin'])]
				}
			]
		};

		it('flags AI steps and unconnected accounts, including inside branches', () => {
			const items = workflowReadiness(definition, {
				aiAvailable: false,
				accounts: [account('x', true), account('linkedin', false)]
			});
			expect(items.map((item) => [item.node, item.fix.href])).toEqual([
				['decide', AI_SETUP_URL],
				['build', AI_SETUP_URL],
				['build', '/accounts'],
				['draft', '/accounts']
			]);
		});

		it('reports nothing until the server says AI is unavailable', () => {
			expect(
				workflowReadiness(definition, {
					accounts: [account('x', true), account('gone', true), account('linkedin', true)]
				})
			).toEqual([]);
		});
	});

	describe('run errors', () => {
		it('explains a missing AI provider and links to the setup guide', () => {
			const described = describeRunError('configure an AI provider before using Build draft');
			expect(described.fix?.href).toBe(AI_SETUP_URL);
			expect(described.message).not.toMatch(/^configure/);
		});
	});
});

it('starts scheduled drafts without placeholders for missing source content', () => {
	expect(newStep('create_draft', 'interval').inputs.text).toEqual({ literal: '' });
	expect(newStep('create_draft', 'manual').inputs.text.literal).toContain('{{source.title}}');
	const digest = templates().find((template) => template.id === 'digest');
	expect(
		digest?.definition.steps?.find((step) => step.kind === 'create_draft')?.inputs.title
	).toBeUndefined();
});

it('keeps the scheduled content prompt to fields a scheduled trigger provides', () => {
	const weekly = templates().find((template) => template.id === 'weekly')!.definition;
	const messages = workflowIssues(weekly, { id: '', published_at: '' }).map(
		(issue) => issue.message
	);
	expect(messages.filter((message) => message.includes('source.'))).toEqual([]);
	const write = weekly.steps?.find((step) => step.kind === 'ai_text');
	expect(String(write?.inputs.instructions?.literal ?? '')).not.toMatch(/update/i);
});

it('projects stable router ports and keeps fallback steps out of the normal continuation', () => {
	const router = newStep('ai_router');
	router.routes = [
		{ id: 'support', label: 'Support', description: 'Questions', steps: [newStep('text')] },
		{ id: 'other', label: 'Other', description: 'Everything else' }
	];
	router.fallback = 'fallback_branch';
	const fallback = newStep('wait');
	router.fallback_steps = [fallback];
	const next = newStep('text');
	const graph = workflowGraph({ schema: 1, source: { kind: 'manual' }, steps: [router, next] });
	expect(graph.nodes[1].routes?.map((r) => r.port)).toEqual([
		'route:support',
		'route:other',
		'fallback_steps'
	]);
	expect(graph.edges.filter((e) => e.source === router.id).map((e) => e.port)).toEqual([
		'route:support',
		'fallback_steps',
		'route:other'
	]);
	expect(graph.edges.some((e) => e.source === fallback.id)).toBe(false);
	const copy = duplicateStep(router);
	expect(copy.routes?.[0].steps?.[0].id).not.toBe(router.routes[0].steps?.[0].id);
	expect(copy.routes?.[0].id).toBe('support');
	expect(
		templates()
			.filter((t) => t.definition.steps?.[0].kind === 'ai_router')
			.map((t) => t.definition.source.kind)
			.sort()
	).toEqual(['comment_received', 'github_release', 'rss']);
});

it('names the steps around a branch, with a free place where a choice leads nowhere', () => {
	const named = (id: string, kind: Step['kind']): Step => ({ id, name: id, kind, inputs: {} });
	const choice = { ...named('choice', 'condition'), then: [named('yes', 'text')], else: [] };
	const definition: Definition = { schema: 1, source: { kind: 'manual' }, steps: [choice] };
	const around = (id: string) => {
		const { previous, next } = neighbours(definition, id);
		return {
			previous: previous.map((item) => item.id),
			next: next.map((item) => [item.choice, item.port, item.id])
		};
	};
	expect(around('source')).toEqual({
		previous: [],
		next: [[undefined, 'after', 'choice']]
	});
	expect(around('choice')).toEqual({
		previous: ['source'],
		next: [
			['Yes', 'then', 'yes'],
			['No', 'else', undefined]
		]
	});
	definition.steps!.push(named('end', 'text'));
	expect(around('choice').next[1]).toEqual(['No', 'else', 'end']);
	expect(around('end').previous.sort()).toEqual(['choice', 'yes']);
});

it('labels a value below a step output by its step and path', () => {
	const references = [
		{ value: 'source.title', label: 'Source: title' },
		{ value: 'order.data', label: 'Read the order: data', dynamic: true },
		{ value: 'order', label: 'Read the order', dynamic: true }
	];
	expect(referenceLabel('source.title', references)).toBe('Source: title');
	expect(referenceLabel('order.data.piece', references)).toBe('Read the order: data.piece');
	expect(referenceLabel('order.other', references)).toBe('Read the order: other');
	expect(referenceLabel('orders.data', references)).toBe('orders.data');
});
