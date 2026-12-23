<script lang="ts">
	// The way to a first post. The server says which steps are done; this only draws them.
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { components } from '#lib/api/types.js';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ui } from '#lib/stores/ui.svelte.ts';

	let {
		setup,
		onhide,
		onschedule
	}: {
		setup: components['schemas']['WorkspaceSetupResponse'];
		onhide: () => void;
		/** Opens the date chooser for the draft that is waiting for a day. */
		onschedule: () => void;
	} = $props();

	const steps = $derived.by(() => {
		const done = new Map((setup.steps ?? []).map((step) => [step.id, step.completed]));
		const written = done.get('composition') ?? false;
		return [
			// Hosted workspaces without a finished checkout see it first.
			...(done.get('subscription') === false
				? [
						{
							id: 'subscription',
							label: m.common_plan(),
							done: false,
							href: setup.next_step === 'subscription' ? setup.action_href : undefined
						}
					]
				: []),
			// Writing needs no account, so it comes before connecting one.
			{ id: 'composition', label: m.ideate_unavailable_action(), done: written, href: '/' },
			{
				id: 'destination',
				label: m.common_connect_an_account(),
				done: done.get('destination') ?? false,
				href: '/settings?tab=accounts'
			},
			{
				id: 'publication',
				label: m.first_steps_schedule(),
				done: done.get('publication') ?? false,
				run: written ? onschedule : undefined
			}
		];
	});
	const next = $derived(steps.find((step) => !step.done)?.id);
	const rowClass = $derived((id: string) => [
		'flex min-h-11 w-full items-center gap-2.5 rounded-md px-2 text-start text-sm hover:bg-card-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
		id === next && 'font-medium'
	]);
</script>

<section
	class="@container mb-6 w-full rounded-lg border bg-card text-start"
	aria-labelledby="first-steps-heading"
	data-testid="first-steps"
>
	<div class="flex items-center justify-between gap-3 ps-4 pe-2 pt-2">
		<h2 id="first-steps-heading" class="text-sm font-medium">{m.first_steps_title()}</h2>
		<Button variant="ghost" size="sm" class="text-muted-foreground" onclick={onhide}
			>{m.common_hide()}</Button
		>
	</div>
	<ol class="grid gap-1 p-2 pt-1 @xl:auto-cols-fr @xl:grid-flow-col">
		{#each steps as step, index (step.id)}
			<li class="min-w-0">
				{#if step.done || !(step.href || step.run)}
					<span class="flex min-h-11 items-center gap-2.5 px-2 text-sm text-muted-foreground">
						{@render mark(step, index)}
						{#if step.done}
							<span class="sr-only">{m.first_steps_done({ step: step.label })}</span>
							<span aria-hidden="true">{step.label}</span>
						{:else}
							{step.label}
						{/if}
					</span>
				{:else if step.run}
					<button type="button" class={rowClass(step.id)} onclick={step.run}>
						{@render action(step, index)}
					</button>
				{:else}
					<a
						href={resolveAppPath(step.href ?? '/')}
						class={rowClass(step.id)}
						onclick={(event) => {
							if (step.id === 'composition' && !ui.startNewPost()) event.preventDefault();
						}}
					>
						{@render action(step, index)}
					</a>
				{/if}
			</li>
		{/each}
	</ol>
</section>

{#snippet action(step: { id: string; label: string; done: boolean }, index: number)}
	{@render mark(step, index)}
	<span class="min-w-0 flex-1">{step.label}</span>
	<ThemeIcon role="chevron-right" class="size-4 shrink-0 text-muted-foreground" />
{/snippet}

{#snippet mark(step: { id: string; done: boolean }, index: number)}
	<span
		class={[
			'flex size-5 shrink-0 items-center justify-center rounded-full border text-xs tabular-nums',
			step.id === next && 'border-primary text-primary'
		]}
		aria-hidden="true"
	>
		{#if step.done}<ThemeIcon role="check" class="size-3 text-success-foreground" />{:else}{index +
				1}{/if}
	</span>
{/snippet}
