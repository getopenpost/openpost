<script lang="ts">
	import { workflowGraph, type GraphRun } from './graph';
	import type { Definition } from './api';
	import NodeIcon from './node-icon.svelte';
	let {
		definition,
		run,
		compact = false
	}: {
		definition: Definition;
		run?: GraphRun;
		/** Draws the bare flow for a list row instead of a framed picture. */
		compact?: boolean;
	} = $props();
	const NODE_SIZE = $derived(compact ? 32 : 36);
	const COLUMN_GAP = $derived(compact ? 44 : 58);
	let width = $state(240);
	// Compact previews display structure and status, without validation badges.
	const graph = $derived(workflowGraph(definition, run, []));
	const total = $derived(Math.max(...graph.nodes.map((node) => node.x / 300)) + 1);
	const columns = $derived.by(() => {
		const fit = Math.floor((width - (compact ? 0 : 32) - NODE_SIZE) / COLUMN_GAP) + 1;
		// A compact flow gives its last place to the count of hidden steps.
		return Math.max(1, compact && total > fit ? fit - 1 : fit);
	});
	const nodes = $derived(graph.nodes.filter((node) => node.x / 300 < columns));
	const hiddenCount = $derived(graph.nodes.length - nodes.length);
	const top = $derived(Math.min(0, ...nodes.map((node) => node.y)));
	const bottom = $derived(Math.max(0, ...nodes.map((node) => node.y)));
	const graphWidth = $derived(
		Math.max(0, ...nodes.map((node) => node.x / 300)) * COLUMN_GAP + NODE_SIZE
	);
	const left = $derived(compact ? 0 : (width - graphWidth) / 2);
	const height = $derived(!compact ? 112 : top === bottom ? NODE_SIZE : 84);
	const inset = $derived(compact ? 0 : 12);
	const preview = $derived(
		nodes.map((node) => ({
			...node,
			x: left + (node.x / 300) * COLUMN_GAP,
			y:
				top === bottom
					? (height - NODE_SIZE) / 2
					: inset + ((node.y - top) / (bottom - top)) * (height - NODE_SIZE - inset * 2)
		}))
	);
	const edges = $derived(
		graph.edges.flatMap((edge) => {
			const from = preview.find((node) => node.id === edge.source);
			const to = preview.find((node) => node.id === edge.target);
			return from && to ? [{ ...edge, from, to }] : [];
		})
	);
</script>

<div
	bind:clientWidth={width}
	class="relative w-full overflow-hidden {compact ? '' : 'rounded-lg bg-muted/40'}"
	style:height={`${height}px`}
	dir="ltr"
	aria-hidden="true"
>
	<svg class="h-full w-full">
		{#each edges as edge}
			<path
				d={`M ${edge.from.x + NODE_SIZE} ${edge.from.y + NODE_SIZE / 2} C ${edge.from.x + NODE_SIZE + 12} ${edge.from.y + NODE_SIZE / 2},${edge.to.x - 12} ${edge.to.y + NODE_SIZE / 2},${edge.to.x} ${edge.to.y + NODE_SIZE / 2}`}
				fill="none"
				stroke="var(--muted-foreground)"
				stroke-width="1.5"
			/>
		{/each}
		{#each preview as node}
			<g transform={`translate(${node.x} ${node.y})`}>
				<foreignObject width={NODE_SIZE} height={NODE_SIZE}>
					<div class="flex h-full items-center justify-center">
						<NodeIcon icon={node.icon} category={node.category} size={compact ? 'sm' : 'md'} />
					</div>
				</foreignObject>
				<rect
					width={NODE_SIZE}
					height={NODE_SIZE}
					rx={node.source ? 12 : 8}
					fill="none"
					stroke={node.state === 'failed'
						? 'var(--destructive)'
						: node.state === 'succeeded'
							? 'var(--success)'
							: node.state === 'awaiting_approval'
								? 'var(--primary)'
								: 'none'}
					stroke-width="1.5"
				/>
			</g>
		{/each}
	</svg>
	{#if hiddenCount}<span
			class={compact
				? 'absolute inset-y-0 flex items-center text-xs text-muted-foreground tabular-nums'
				: 'absolute end-2 top-2 rounded-md border bg-card px-1.5 py-0.5 text-xs text-muted-foreground'}
			style:left={compact ? `${graphWidth + 10}px` : undefined}>+{hiddenCount}</span
		>{/if}
</div>
