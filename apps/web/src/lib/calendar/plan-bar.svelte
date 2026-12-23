<!-- The plan in one line: what it is, what it still needs, how full the week is, and the way out. -->
<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { ProblemGroup } from './plan-choices.ts';
	import type { WeekPlan } from './week-plan.svelte.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';

	let {
		plan,
		leaving,
		element = $bindable(null),
		onclose
	}: {
		plan: WeekPlan;
		/** A ghost in hand is away from the days and would go back to the list. */
		leaving: boolean;
		element?: HTMLElement | null;
		onclose: () => void;
	} = $props();

	const posts = (count: number) =>
		count === 1 ? m.common_1_post() : m.calendar_day_posts_summary({ count });
	const days = (count: number) =>
		count === 1 ? m.public_profile_days_one() : m.public_profile_days_many({ count });
	const done = $derived(plan.phase === 'done');
	/** The button that was pressed goes away with its answer, so the next one takes the focus. */
	let next = $state<HTMLElement | null>(null);
	$effect(() => {
		void done;
		if (next && document.activeElement === document.body) next.focus({ preventScroll: true });
	});
	const saving = $derived(plan.phase === 'saving');
	const sent = $derived(plan.outcomes.filter(({ reason }) => !reason).length);
	const kept = $derived(
		plan.outcomes
			.filter(({ reason }) => reason)
			.map(({ id, title, reason }) => ({ id, title, problem: reason }))
	);
	const summary = $derived.by(() => {
		if (done) return sent ? m.plan_scheduled({ posts: posts(sent) }) : m.plan_none_scheduled();
		if (!plan.ready) return m.plan_looking();
		if (plan.empty) return m.plan_no_drafts();
		if (!plan.ghosts.length) return m.plan_nothing_fits();
		return m.plan_summary({ posts: posts(plan.ghosts.length), days: days(plan.dayCount) });
	});
	/** One shared need says what it is; several only say how many. */
	function need(groups: readonly ProblemGroup<unknown>[]) {
		const count = groups.reduce((sum, { posts }) => sum + posts.length, 0);
		return groups.length === 1
			? `${count} · ${groups[0].problem.replace(/\.$/, '')}`
			: m.plan_need_something({ count });
	}
	const groups = $derived(
		done
			? [...Map.groupBy(kept, ({ problem }) => problem)].map(([problem, posts]) => ({
					problem,
					posts
				}))
			: plan.problems
	);
</script>

<section
	bind:this={element}
	data-slot="mobile-action-bar"
	data-testid="plan-bar"
	aria-label={m.plan_my_week()}
	class={['bar', leaving && 'leaving']}
>
	<div class="about">
		<p class="me-2 text-sm font-semibold tabular-nums" role="status">
			{leaving ? m.plan_drop_to_leave_out() : summary}
		</p>
		{#if !leaving}
			{#if groups.length && !saving}
				<DropdownMenu.Root>
					<DropdownMenu.Trigger>
						{#snippet child({ props })}
							<Button
								{...props}
								variant="ghost"
								size="sm"
								class="min-w-0 shrink text-warning-foreground"
							>
								<span class="truncate">{need(groups)}</span>
								<ThemeIcon role="chevron-down" class="size-3.5 shrink-0" />
							</Button>
						{/snippet}
					</DropdownMenu.Trigger>
					<DropdownMenu.Content align="start" class="max-h-80 w-80">
						<DropdownMenu.Label class="text-sm font-normal"
							>{done ? m.plan_stayed_drafts() : m.plan_stay_drafts()}</DropdownMenu.Label
						>
						{#each groups as group (group.problem)}
							<DropdownMenu.Group>
								<DropdownMenu.GroupHeading class="whitespace-normal"
									>{group.problem}</DropdownMenu.GroupHeading
								>
								{#each group.posts as post (post.id)}
									<DropdownMenu.Item class="min-h-9">
										{#snippet child({ props })}
											<a
												{...props}
												href={resolveAppPath(`/publications/${encodeURIComponent(post.id)}`)}
											>
												<ThemeIcon role="edit" class="size-4 shrink-0" /><span
													class="truncate"
													dir="auto">{post.title}</span
												>
											</a>
										{/snippet}
									</DropdownMenu.Item>
								{/each}
							</DropdownMenu.Group>
						{/each}
					</DropdownMenu.Content>
				</DropdownMenu.Root>
			{/if}
			{#if plan.open && plan.waiting.length}
				<DropdownMenu.Root>
					<DropdownMenu.Trigger>
						{#snippet child({ props })}
							<Button {...props} variant="ghost" size="sm" class="shrink-0 text-muted-foreground">
								{m.plan_waiting({ count: plan.waiting.length })}
								<ThemeIcon role="chevron-down" class="size-3.5 shrink-0" />
							</Button>
						{/snippet}
					</DropdownMenu.Trigger>
					<DropdownMenu.Content align="start" class="max-h-80 w-80">
						<DropdownMenu.Group
							><DropdownMenu.GroupHeading>{m.plan_add_draft()}</DropdownMenu.GroupHeading>
							{#each plan.waiting as draft (draft.id)}
								<DropdownMenu.Item
									class="min-h-9 flex-nowrap"
									onSelect={() => plan.bringBack(draft.id)}
								>
									<ThemeIcon role="add" class="size-4 shrink-0" />
									<span class="min-w-0">
										<span class="block truncate text-ui-start" dir="auto">{draft.title}</span>
										{#if draft.problem}<span class="block truncate text-xs text-muted-foreground"
												>{draft.problem}</span
											>{/if}
									</span>
								</DropdownMenu.Item>
							{/each}
						</DropdownMenu.Group>
					</DropdownMenu.Content>
				</DropdownMenu.Root>
			{/if}
			{#if plan.error}<InlineNotice tone="error" size="compact" class="basis-full"
					>{plan.error}</InlineNotice
				>{/if}
		{/if}
	</div>
	<div class="actions">
		{#if done}
			<Button variant="ghost" size="sm" disabled={plan.undoing} onclick={onclose}
				>{m.common_done()}</Button
			>
			{#if plan.takeBack}
				<Button
					bind:ref={next}
					variant="outline"
					size="sm"
					disabled={plan.undoing}
					onclick={() => plan.undoSchedule()}>{m.common_undo()}</Button
				>
			{/if}
		{:else}
			{#if plan.ready && !plan.empty}
				<div class="pace" role="group" aria-label={m.create_week_goal()}>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={m.plan_fewer()}
						disabled={!plan.open || !plan.ready || plan.choices.perWeek <= 1}
						onclick={() => plan.setPerWeek(plan.choices.perWeek - 1)}
						><ThemeIcon role="remove" class="size-4" /></Button
					>
					<span class="text-sm tabular-nums" aria-live="polite"
						>{m.plan_per_week({ count: plan.choices.perWeek })}</span
					>
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label={m.plan_more()}
						disabled={!plan.open || !plan.ready}
						onclick={() => plan.setPerWeek(plan.choices.perWeek + 1)}
						><ThemeIcon role="add" class="size-4" /></Button
					>
				</div>
				<Button
					variant="ghost"
					size="sm"
					disabled={!plan.open || !plan.ghosts.length}
					onclick={() => plan.shuffle()}
					><ThemeIcon role="swap" class="size-4" />{m.plan_shuffle()}</Button
				>
			{/if}
			<Button variant="ghost" size="sm" class="cancel" disabled={saving} onclick={onclose}
				>{m.common_cancel()}</Button
			>
			{#if plan.ready && !plan.empty}
				<Button
					bind:ref={next}
					size="sm"
					class="send"
					disabled={!plan.open || !plan.ghosts.length}
					onclick={() => void plan.schedule()}
				>
					{saving
						? m.plan_scheduling()
						: plan.sendable
							? m.plan_schedule({ posts: posts(plan.sendable) })
							: m.plan_save_drafts()}
				</Button>
			{/if}
		{/if}
	</div>
</section>

<style>
	.bar {
		z-index: 20;
		display: flex;
		flex-shrink: 0;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.375rem 0.5rem;
		margin-block: 0.75rem;
		border: 1px solid var(--border);
		border-radius: var(--radius-lg);
		background: var(--popover);
		box-shadow: 0 6px 20px -12px rgb(0 0 0 / 0.3);
		padding: 0.5rem;
		padding-inline-start: 1rem;
		color: var(--popover-foreground);
		transition:
			border-color 120ms ease-out,
			opacity 180ms ease-out;
		@starting-style {
			opacity: 0;
		}
	}
	.leaving {
		border-color: var(--primary);
		border-style: dashed;
	}
	.about {
		display: flex;
		flex: 1 0 auto;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.125rem 0.25rem;
		max-width: 100%;
	}
	.about > p {
		white-space: nowrap;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: flex-end;
		gap: 0.25rem;
		margin-inline-start: auto;
	}
	.pace {
		display: flex;
		align-items: center;
	}
	@media (width < 48rem) {
		.bar {
			position: sticky;
			bottom: calc(var(--mobile-bottom-nav-clearance, 0px) + 0.75rem);
			margin-block-end: 0;
			padding-inline-start: 0.75rem;
		}
		/* A small bar over a long list: the words, what is left over, then the pace beside the way on. */
		.about {
			flex-basis: 100%;
			column-gap: 0.75rem;
			padding-inline-end: 5rem;
		}
		.about > p {
			display: flex;
			align-items: center;
			min-height: 2.5rem;
			margin: 0;
			white-space: normal;
		}
		.about :global(button) {
			margin-inline-start: -0.625rem;
		}
		.about :global(button + button) {
			margin-inline-start: 0;
		}
		.actions :global(.cancel) {
			position: absolute;
			inset-block-start: 0.375rem;
			inset-inline-end: 0.5rem;
		}
		.actions {
			flex: 1 1 100%;
			justify-content: space-between;
		}
		.actions :global(.send) {
			flex: 1 1 100%;
			min-height: 2.75rem;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.bar {
			transition: none;
		}
	}
</style>
