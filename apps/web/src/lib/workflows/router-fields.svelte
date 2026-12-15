<script lang="ts">
	import { tick } from 'svelte';
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { Label } from '@openpost/ui/components/label';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import Choice from './choice.svelte';
	import type { Step } from './api';
	let {
		step,
		comment,
		onchange
	}: { step: Step; comment: boolean; onchange: (edit: (target: Step) => void) => void } = $props();
	const routes = $derived(step.routes ?? []);
	const hasFallback = $derived(Boolean(step.fallback_steps?.length));
	function move(i: number, by: number) {
		onchange((target) => {
			const list = target.routes!;
			list.splice(i + by, 0, ...list.splice(i, 1));
		});
	}
	async function add() {
		const id = 'route_' + crypto.randomUUID().slice(0, 8);
		onchange((target) => target.routes!.push({ id, label: '', description: '' }));
		await tick();
		document.getElementById('route-' + id)?.focus();
	}
	function threshold(key: 'minimum_probability' | 'minimum_margin', value: number) {
		if (Number.isFinite(value)) onchange((target) => (target[key] = value / 100));
	}
</script>

<div class="min-w-0 space-y-4">
	<div class="divide-y border-y">
		{#each routes as route, i (route.id)}
			{@const number = i + 1}
			<section class="min-w-0 space-y-2 py-3" aria-label={m.workflows_route_number({ number })}>
				<div class="flex items-center gap-1">
					<Label class="me-auto min-w-0" for={'route-' + route.id}
						>{m.workflows_route_number({ number })}</Label
					>
					{#if i > 0}<Button
							variant="ghost"
							size="icon-sm"
							aria-label={m.workflows_route_up({ number })}
							onclick={() => move(i, -1)}><ThemeIcon role="chevron-up" class="size-4" /></Button
						>{/if}
					{#if i < routes.length - 1}<Button
							variant="ghost"
							size="icon-sm"
							aria-label={m.workflows_route_down({ number })}
							onclick={() => move(i, 1)}><ThemeIcon role="chevron-down" class="size-4" /></Button
						>{/if}
					{#if routes.length > 2 && !route.steps?.length}<Button
							size="icon-sm"
							variant="ghost"
							aria-label={m.workflows_route_remove({ number })}
							onclick={() => onchange((target) => target.routes!.splice(i, 1))}
							><ThemeIcon role="delete" class="size-4" /></Button
						>{/if}
				</div>
				<Input
					id={'route-' + route.id}
					maxlength={60}
					placeholder={m.workflows_route_label()}
					value={route.label}
					oninput={(event) =>
						onchange((target) => (target.routes![i].label = event.currentTarget.value))}
				/>
				<Textarea
					aria-label={m.workflows_route_description()}
					placeholder={m.workflows_route_description()}
					rows={2}
					class="min-h-16"
					maxlength={900}
					value={route.description}
					oninput={(event) =>
						onchange((target) => (target.routes![i].description = event.currentTarget.value))}
				/>
			</section>
		{/each}
	</div>
	{#if routes.length < 12}<Button size="sm" variant="outline" onclick={add}
			><ThemeIcon role="add" class="size-4" />{m.workflows_route_add()}</Button
		>{/if}
	<div class="space-y-2">
		<Label for="router-fallback">{m.workflows_route_uncertain()}</Label>
		<Choice
			id="router-fallback"
			disabled={hasFallback}
			value={step.fallback ?? 'skip'}
			options={[
				{ value: 'skip', label: m.workflows_route_skip() },
				...(comment || step.fallback === 'review'
					? [{ value: 'review', label: m.workflows_comment_review() }]
					: []),
				{ value: 'fallback_branch', label: m.workflows_route_branch() }
			]}
			onchange={(value) => {
				if (value === 'skip' || value === 'review' || value === 'fallback_branch')
					onchange((target) => (target.fallback = value));
			}}
		/>
		{#if step.fallback === 'fallback_branch'}<p class="text-xs text-muted-foreground">
				{m.workflows_route_review_only()}
				{hasFallback ? m.workflows_route_has_steps() : m.workflows_route_fallback_empty()}
			</p>{/if}
	</div>
	<details class="border-t pt-3">
		<summary
			class="cursor-pointer rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring"
			>{m.workflows_route_thresholds()}</summary
		>
		<div class="mt-3 grid grid-cols-2 gap-3">
			{#each ['minimum_probability', 'minimum_margin'] as key}
				{@const probability = key === 'minimum_probability'}
				<div class="flex min-w-0 flex-col justify-between gap-2">
					<Label for={key}
						>{probability ? m.workflows_route_probability() : m.workflows_route_margin()}</Label
					>
					<Input
						type="number"
						id={key}
						required
						step="any"
						min={probability ? 0.000001 : 0}
						max={probability ? 100 : 99.999999}
						value={Number(
							(
								((probability ? step.minimum_probability : step.minimum_margin) ??
									(probability ? 0.85 : 0.15)) * 100
							).toFixed(6)
						)}
						onchange={(e) => {
							if (e.currentTarget.checkValidity())
								threshold(
									probability ? 'minimum_probability' : 'minimum_margin',
									e.currentTarget.valueAsNumber
								);
							else e.currentTarget.reportValidity();
						}}
					/>
				</div>
			{/each}
		</div>
		<p class="mt-2 text-xs text-muted-foreground">{m.workflows_route_margin_help()}</p>
	</details>
</div>
