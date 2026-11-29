import { z } from 'zod';
import type { Definition, Step, Run } from './api';
import type { ThemeIconRole } from '$lib/themes';
import {
	findStep,
	actionCatalog,
	actionCategory,
	sourceIcon,
	sourceLabel,
	stepDisplayName,
	type NodeCategory
} from './catalog';
import { workflowIssues, type Issue } from './validation';
import { m } from '$lib/paraglide/messages';
export type GraphRun = {
	source?: Run['source'];
	steps?: { step_id: string; state: string }[] | null;
};
export type Port = 'after' | 'then' | 'else';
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
export function sourceSummary(source: Definition['source']): string {
	if (source.kind === 'rss') return host(source.url) || m.workflows_trigger();
	if (source.kind === 'github_release') return source.repository || m.workflows_trigger();
	return m.workflows_trigger();
}

export function stepSummary(step: Step): string {
	const inputs = step.inputs ?? {};
	switch (step.kind) {
		case 'build_draft':
		case 'create_draft': {
			if (inputs.social_set_id?.literal) return m.workflows_summary_set();
			const accounts = inputs.account_ids?.literal;
			return Array.isArray(accounts) && accounts.length
				? m.workflows_summary_accounts({ count: accounts.length })
				: '';
		}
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
	const catalog = new Map(actionCatalog().map((entry) => [entry.kind, entry]));
	const nodes: GraphNode[] = [
		{
			id: 'source',
			x: 0,
			y: 0,
			label: sourceLabel(definition.source.kind),
			description: sourceSummary(definition.source),
			icon: sourceIcon(definition.source.kind),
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
			...steps.map((step) =>
				step.kind === 'condition' || step.kind === 'ai_decision'
					? height(step.then ?? []) + height(step.else ?? [])
					: 1
			)
		);
	}
	type SequenceTail = { x: number; ends: End[] };
	function sequence(steps: Step[], x: number, y: number, ends: End[]): SequenceTail {
		for (const step of steps) {
			const entry = catalog.get(step.kind);
			const branch = step.kind === 'condition' || step.kind === 'ai_decision';
			const label = stepDisplayName(step);
			const kindLabel = entry?.label ?? '';
			nodes.push({
				id: step.id,
				x,
				y,
				label,
				description: stepSummary(step) || (label === kindLabel ? '' : kindLabel),
				icon: entry?.icon ?? 'settings',
				category: actionCategory(step.kind),
				branch,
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
				const yes = sequence(step.then ?? [], x, y - height(step.else ?? []) * 80, [
					{ id: step.id, port: 'then' }
				]);
				const no = sequence(step.else ?? [], x, y + height(step.then ?? []) * 80, [
					{ id: step.id, port: 'else' }
				]);
				x = Math.max(yes.x, no.x);
				ends = [...yes.ends, ...no.ends];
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
	const moving = findStep(definition.steps ?? [], target);
	return Boolean(moving && findStep([moving], source));
}
