import { z } from 'zod';
import type { Definition, Step, Run } from './api';
import type { ThemeIconRole } from '@openpost/ui/themes/index';
import {
	findStep,
	actions,
	isBranch,
	sources,
	sourceLabel,
	intervalLabel,
	stepDisplayName,
	type NodeCategory
} from './catalog';
import { workflowIssues, type Issue } from './validation';
import { m } from '#lib/paraglide/messages.js';
export type GraphRun = {
	source?: Run['source'];
	steps?: { step_id: string; state: string }[] | null;
};
import type { BranchPort } from './operations';
export type Port = 'after' | BranchPort;
type Branch = { port: BranchPort; label: string; steps: Step[] };
export const routerHeader = 76;
export const routeHeight = 44;
function branches(step: Step): Branch[] {
	if (step.kind === 'ai_router') {
		const items: Branch[] = (step.routes ?? []).map((route, i) => ({
			port: `route:${route.id}`,
			label: route.label || m.workflows_route_number({ number: i + 1 }),
			steps: route.steps ?? []
		}));
		if (step.fallback === 'fallback_branch')
			items.push({
				port: 'fallback_steps',
				label: m.workflows_route_fallback(),
				steps: step.fallback_steps ?? []
			});
		return items;
	}
	return isBranch(step.kind)
		? [
				{ port: 'then', label: m.common_yes(), steps: step.then ?? [] },
				{ port: 'else', label: m.common_no(), steps: step.else ?? [] }
			]
		: [];
}
export type GraphNode = {
	id: string;
	x: number;
	y: number;
	label: string;
	description: string;
	icon: ThemeIconRole;
	category: NodeCategory;
	source?: boolean;
	branch?: boolean;
	routes?: Pick<Branch, 'port' | 'label'>[];
	issues: number;
	state?: string;
};
const urlText = z.string().catch('');
function host(value: string | undefined): string {
	const url = value?.trim();
	if (!url) return '';
	try {
		return new URL(url).host;
	} catch {
		return '';
	}
}

/** One line that says how a node is set up, so the canvas reads without opening each node. */
function sourceSummary(source: Definition['source']): string {
	if (source.kind === 'rss') return host(source.url) || m.workflows_trigger();
	if (source.kind === 'github_release') return source.repository || m.workflows_trigger();
	if (source.kind === 'interval') return intervalLabel(source.interval_minutes ?? 1440);
	return m.workflows_trigger();
}

function draftSummary(step: Step): string {
	const inputs = step.inputs ?? {};
	if (step.kind === 'create_draft' && inputs.source_publication_id) {
		const revision = Number(inputs.source_revision?.literal);
		return Number.isSafeInteger(revision) && revision > 0
			? m.workflows_post_revision_label({ revision })
			: '';
	}
	if (inputs.social_set_id?.literal) return m.workflows_summary_set();
	const accounts = inputs.account_ids?.literal;
	return Array.isArray(accounts) && accounts.length
		? m.day_posts_destination_count({ count: accounts.length })
		: '';
}

function stepSummary(step: Step): string {
	const inputs = step.inputs ?? {};
	switch (step.kind) {
		case 'ai_router':
			return m.workflows_route_count({ count: step.routes?.length ?? 0 });
		case 'build_draft':
		case 'create_draft':
			return draftSummary(step);
		case 'wait':
		case 'schedule': {
			const minutes = Number(inputs.minutes?.literal);
			return Number.isFinite(minutes) && minutes > 0 ? m.workflows_summary_after({ minutes }) : '';
		}
		case 'http_request': {
			const target = host(urlText.parse(inputs.url?.literal));
			return target ? `${String(inputs.method?.literal ?? 'GET')} ${target}` : '';
		}
		case 'read_feed':
			return host(urlText.parse(inputs.url?.literal));
		default:
			return '';
	}
}

type GraphEdge = {
	id: string;
	source: string;
	target: string;
	port: Port;
};
export function workflowGraph(
	definition: Definition,
	run?: GraphRun,
	issues: Issue[] = workflowIssues(definition, run?.source)
) {
	const nodes: GraphNode[] = [
		{
			id: 'source',
			x: 0,
			y: 0,
			label: sourceLabel(definition.source.kind),
			description: sourceSummary(definition.source),
			icon: sources[definition.source.kind]?.icon,
			category: 'triggers',
			source: true,
			issues: issues.filter((x) => x.node === 'source').length,
			state: run ? 'succeeded' : undefined
		}
	];
	const edges: GraphEdge[] = [];
	type End = { id: string; port: Port };
	function height(steps: Step[]): number {
		return Math.max(
			1,
			...steps.map((step) => branches(step).reduce((sum, b) => sum + height(b.steps), 0))
		);
	}
	type SequenceTail = { x: number; ends: End[] };
	function sequence(steps: Step[], x: number, y: number, ends: End[]): SequenceTail {
		for (const step of steps) {
			const entry = actions[step.kind];
			const paths = branches(step);
			const branch = paths.length > 0;
			const label = stepDisplayName(step);
			const kindLabel = entry?.label?.() ?? '';
			nodes.push({
				id: step.id,
				x,
				y,
				label,
				description: stepSummary(step) || (label === kindLabel ? '' : kindLabel),
				icon: entry?.icon ?? 'settings',
				category: entry?.category ?? 'data',
				branch,
				routes:
					step.kind === 'ai_router' ? paths.map(({ port, label }) => ({ port, label })) : undefined,
				issues: issues.filter((issue) => issue.node === step.id).length,
				state: run?.steps?.find((result) => result.step_id === step.id)?.state
			});
			for (const end of ends)
				edges.push({
					id: `${end.id}:${end.port}:${step.id}`,
					source: end.id,
					target: step.id,
					port: end.port
				});
			x += 300;
			ends = [{ id: step.id, port: 'after' }];
			if (branch) {
				const sizes = paths.map((path) => height(path.steps));
				let top = y - sizes.reduce((a, b) => a + b, 0) * 80;
				let right = x;
				ends = [];
				for (const [index, path] of paths.entries()) {
					const center = top + sizes[index] * 80;
					const tail = sequence(path.steps, x, center, [{ id: step.id, port: path.port }]);
					top += sizes[index] * 160;
					right = Math.max(right, tail.x);
					if (path.port !== 'fallback_steps') ends.push(...tail.ends);
				}
				x = right;
			}
		}
		return { x, ends };
	}
	sequence(definition.steps ?? [], 300, 0, [{ id: 'source', port: 'after' }]);
	return { nodes, edges };
}

// Connections move a step and its branch, rather than authoring an arbitrary DAG.
export function connectionWouldLoop(definition: Definition, source: string, target: string) {
	if (source === target) return true;
	const moving = findStep(definition.steps, target);
	return Boolean(moving && findStep([moving], source));
}

/** A step next to another one. Without an id, nothing follows on that path yet. */
export type Neighbour = {
	id?: string;
	port: Port;
	/** The choice that leads there, when the step branches. */
	choice?: string;
	label: string;
	icon?: ThemeIconRole;
	category?: NodeCategory;
};

type Surroundings = { previous: Neighbour[]; next: Neighbour[] };

/** What comes right before and after a step, with one entry for each choice of a branch. */
export function neighbours(definition: Definition, id: string): Surroundings {
	const { nodes, edges } = workflowGraph(definition, undefined, []);
	const byID = new Map(nodes.map((node) => [node.id, node]));
	const node = byID.get(id);
	if (!node) return { previous: [], next: [] };
	const beside = (nodeID: string, port: Port, choice?: string): Neighbour => {
		const { label = '', icon, category } = byID.get(nodeID) ?? {};
		return { id: nodeID, port, choice, label, icon, category };
	};
	type Path = { port: Port; label?: string };
	const paths: Path[] =
		node.routes ??
		(node.branch
			? [
					{ port: 'then', label: m.common_yes() },
					{ port: 'else', label: m.common_no() }
				]
			: [{ port: 'after' }]);
	return {
		// Two empty choices can both lead on to the same step.
		previous: [
			...new Set(edges.filter((edge) => edge.target === id).map((edge) => edge.source))
		].map((source) => beside(source, 'after')),
		next: paths.map(({ port, label }) => {
			const edge = edges.find((edge) => edge.source === id && edge.port === port);
			return edge ? beside(edge.target, port, label) : { port, choice: label, label: '' };
		})
	};
}
