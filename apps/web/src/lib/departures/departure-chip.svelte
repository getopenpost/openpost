<!-- What is still leaving, wherever you are. Goes by itself when all is well, stays when it is not. -->
<script lang="ts">
	import { createQueries } from '@tanstack/svelte-query';
	import { untrack } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { fly } from 'svelte/transition';
	import { cssColor, ditherMaskStyle, styleString } from '@openpost/dither/engine';
	import { Button } from '@openpost/ui/components/button';
	import { reducedMotion } from '@openpost/ui/motion';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { components } from '#lib/api/types.js';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { networkColor } from '#lib/network-colors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { auth } from '#lib/stores/auth.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { departurePhase, laneStage, type DeparturePhase } from './departure.ts';
	import { departureQueryOptions, departures } from './departures.svelte.ts';

	type Publication = components['schemas']['PublicationResponse'];

	/** Long enough to read the good news, short enough not to be in the way. */
	const LINGER = 5_000;
	const MARKS = 8;

	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const actorId = $derived($auth.user?.id ?? '');
	$effect(() => {
		const actor = actorId;
		const workspace = workspaceId;
		untrack(() => departures.enter(actor, workspace));
	});

	const queries = createQueries(() => ({
		queries: departures.ids.map((id) => departureQueryOptions(workspaceId, id))
	}));
	let now = $state(Date.now());
	$effect(() => {
		if (!departures.ids.length) return;
		const clock = setInterval(() => (now = Date.now()), 5_000);
		return () => clearInterval(clock);
	});

	interface Followed {
		id: string;
		publication?: Publication;
		phase: DeparturePhase;
		at: number;
		/** Deleted, or a draft again: nothing left to follow. */
		gone: boolean;
	}
	const followed = $derived(
		queries.flatMap((query, index): Followed[] => {
			const publication: Publication | undefined = query.data;
			const at = Math.max(now, query.dataUpdatedAt);
			if (!publication) {
				const id = departures.ids[index];
				return query.isError && id ? [{ id, phase: 'idle', at, gone: true }] : [];
			}
			return [
				{
					id: publication.id,
					publication,
					phase: departurePhase(publication, at),
					at,
					// The cache can hold the draft it was until the first answer arrives.
					gone: publication.status === 'draft' && query.isFetchedAfterMount && !query.isFetching
				}
			];
		})
	);

	const told = new SvelteMap<string, DeparturePhase>();
	$effect(() => {
		for (const item of followed) {
			if (item.gone) {
				untrack(() => departures.forget(item.id));
				continue;
			}
			if (!item.publication) continue;
			const { id, phase, publication } = item;
			const before = untrack(() => told.get(id));
			if (before === phase) continue;
			untrack(() => told.set(id, phase));
			if (phase === 'going' || phase === 'idle') continue;
			untrack(() =>
				ui.invalidatePublications(
					{ workspaceId: publication.workspace_id, scopes: ['activity', 'calendar'] },
					{ immediate: true }
				)
			);
		}
	});
	// Good news leaves by itself.
	$effect(() => {
		const done = followed.filter((item) => item.phase === 'live').map(({ id }) => id);
		if (!done.length) return;
		const timer = setTimeout(() => done.forEach((id) => departures.forget(id)), LINGER);
		return () => clearTimeout(timer);
	});

	const visible = $derived(
		followed.flatMap((item) =>
			item.publication && !item.gone && !departures.isShown(item.id)
				? [{ ...item, publication: item.publication }]
				: []
		)
	);
	// Several posts at once are one summary.
	const summary = $derived.by(() => {
		const marks = visible.flatMap(({ publication, at }) =>
			(publication.renditions ?? []).map((item) => ({
				id: item.id,
				platform: item.platform,
				stage: laneStage(item, at)
			}))
		);
		const live = marks.filter(({ stage }) => stage === 'live').length;
		const failed = marks.filter(({ stage }) => stage === 'failed' || stage === 'yours').length;
		const going = visible.some(({ phase }) => phase === 'going' || phase === 'idle');
		return { marks, live, failed, going, total: marks.length };
	});
	const text = $derived(
		!summary.going && summary.failed
			? m.departure_not_published({ count: summary.failed })
			: summary.live || !summary.going
				? m.departure_count({ count: summary.live, total: summary.total })
				: m.posts_going_out()
	);
	const href = $derived(
		resolveAppPath(
			visible.length === 1 ? `/publications/${encodeURIComponent(visible[0].id)}` : '/publications'
		)
	);
	const slide = () => ({ y: reducedMotion() ? 0 : 12, duration: reducedMotion() ? 0 : 220 });
</script>

{#if visible.length && summary.total}
	<div class="chip" transition:fly={slide()} data-testid="departure-chip">
		<a {href} class="open">
			{#if summary.total <= MARKS}
				<span class="marks" aria-hidden="true">
					{#each summary.marks as mark (mark.id)}
						<span class="mark" data-stage={mark.stage}>
							<span
								style={styleString({
									'background-color': cssColor(networkColor(mark.platform)),
									...ditherMaskStyle(0.85)
								})}
							></span>
						</span>
					{/each}
				</span>
			{/if}
			<span role="status" class={['tabular-nums', summary.failed && 'text-destructive']}
				>{text}</span
			>
		</a>
		{#if !summary.going}
			<Button
				variant="ghost"
				size="icon-sm"
				class="rounded-full text-muted-foreground pointer-coarse:size-11"
				aria-label={m.common_dismiss()}
				onclick={() => visible.forEach(({ id }) => departures.forget(id))}
			>
				<ThemeIcon role="close" class="size-3.5" />
			</Button>
		{/if}
	</div>
{/if}

<style>
	.chip {
		position: fixed;
		inset-block-end: 1.25rem;
		inset-inline-end: 1.25rem;
		z-index: 40;
		display: flex;
		align-items: center;
		border: 1px solid var(--border);
		border-radius: 999px;
		background: var(--popover);
		color: var(--popover-foreground);
		box-shadow: 0 4px 16px rgb(0 0 0 / 12%);
	}
	.open {
		display: flex;
		align-items: center;
		gap: 0.625rem;
		min-height: 2.25rem;
		padding-inline: 0.875rem;
		border-radius: inherit;
		font-size: 0.875rem;
		font-weight: 500;
		outline: none;
	}
	.open:focus-visible {
		box-shadow: 0 0 0 2px var(--ring);
	}
	.marks {
		display: flex;
		gap: 3px;
	}
	.mark {
		width: 12px;
		height: 8px;
		overflow: hidden;
		border-radius: 1px;
		background: color-mix(in oklab, var(--popover-foreground) 18%, transparent);
	}
	.mark span {
		display: block;
		height: 100%;
		transform: translateX(-101%);
		transition: transform 300ms ease-out;
	}
	.mark[data-stage='live'] span {
		transform: none;
	}
	.mark[data-stage='failed'],
	.mark[data-stage='yours'] {
		background: var(--destructive);
	}
	:global([dir='rtl']) .mark {
		transform: scaleX(-1);
	}
	@media (pointer: coarse) {
		.open {
			min-height: 2.75rem;
		}
	}
	/* Above the bottom navigation and the composer's own bar. */
	@media (max-width: 767px) {
		.chip {
			inset-block-end: calc(var(--mobile-bottom-nav-clearance, 0px) + 4.5rem);
			inset-inline-end: 0.75rem;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.mark span {
			transition: none;
		}
	}
</style>
