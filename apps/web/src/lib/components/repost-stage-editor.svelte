<script lang="ts">
	import { untrack } from 'svelte';
	import type { components } from '#lib/api/types.js';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import AppSelect from './app-select.svelte';
	import Disclosure from './disclosure.svelte';
	import SettingSwitch from './setting-switch.svelte';
	import {
		applyRepostStages,
		maxDeadline,
		maxRepostStages,
		nextRepostDelay,
		repostTimeLabel,
		repostTimes
	} from './repost-schedule.ts';

	type RepostRule = components['schemas']['Rule'];
	type RepostStage = components['schemas']['Stage'];

	interface Props {
		rule: RepostRule;
		idPrefix: string;
		disabled?: boolean;
		onChange?: () => void;
	}

	let { rule = $bindable(), idPrefix, disabled = false, onChange }: Props = $props();

	const stages = $derived(
		rule.stages?.length
			? rule.stages
			: [{ delay_seconds: rule.delay_seconds, unrepost_previous: false }]
	);
	const lastDelay = $derived(stages[stages.length - 1].delay_seconds);
	const nextDelay = $derived(nextRepostDelay(stages));
	const minimums = [
		['min_likes', m.repost_min_likes()],
		['min_comments', m.repost_min_comments()],
		['min_reposts', m.repost_min_reposts()],
		['min_views', m.repost_min_views()]
	] as const;
	const minimumCount = $derived(minimums.filter(([field]) => rule[field] > 0).length);
	let conditionsOpen = $state(untrack(() => minimumCount > 0 || rule.require_plateau));

	// API-authored schedules can use any whole second. Keep their exact values selectable.
	function timeOptions(current: number, after: number, before: number) {
		const times = repostTimes.filter((time) => time > after && time < before);
		if (!times.includes(current)) {
			times.push(current);
			times.sort((a, b) => a - b);
		}
		return times.map((value) => ({ value: String(value), label: repostTimeLabel(value) }));
	}

	function setStages(next: RepostStage[]) {
		applyRepostStages(rule, next);
		onChange?.();
	}

	function updateStage(index: number, update: Partial<RepostStage>) {
		setStages(stages.map((stage, i) => (i === index ? { ...stage, ...update } : stage)));
	}

	function addStage() {
		if (nextDelay === undefined) return;
		setStages([...stages, { delay_seconds: nextDelay, unrepost_previous: true }]);
	}

	function setMinimum(field: (typeof minimums)[number][0], input: HTMLInputElement) {
		const value = Math.min(1_000_000_000_000, Math.max(0, Math.trunc(input.valueAsNumber || 0)));
		if (input.value && input.valueAsNumber !== value) input.value = String(value);
		rule[field] = value;
		onChange?.();
	}
</script>

<fieldset class="@container grid min-w-0 gap-3">
	<legend class="text-sm font-medium">{m.repost_schedule()}</legend>
	<p class="mt-1 text-sm text-pretty text-muted-foreground" id={`${idPrefix}-origin`}>
		{m.repost_schedule_origin()}
	</p>
	{#each stages as stage, index (index)}
		<div class="grid min-w-0 gap-1">
			<div
				class="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5 @xs:grid-cols-[minmax(6.5rem,1fr)_minmax(0,2fr)_auto]"
			>
				<Label class="col-span-full @xs:col-span-1" for={`${idPrefix}-stage-${index}`}
					>{m.repost_stage({ count: index + 1 })}</Label
				>
				<AppSelect
					id={`${idPrefix}-stage-${index}`}
					class={stages.length === 1 ? 'col-span-2 w-full min-w-0' : 'w-full min-w-0'}
					ariaDescribedBy={`${idPrefix}-origin`}
					value={String(stage.delay_seconds)}
					options={timeOptions(
						stage.delay_seconds,
						stages[index - 1]?.delay_seconds ?? -1,
						stages[index + 1]?.delay_seconds ?? maxDeadline
					)}
					{disabled}
					onValueChange={(value) => updateStage(index, { delay_seconds: Number(value) })}
				/>
				{#if stages.length > 1}
					<Button
						type="button"
						variant="ghost"
						size="icon"
						class="text-muted-foreground hover:text-destructive"
						{disabled}
						aria-label={m.repost_remove_stage({ count: index + 1 })}
						onclick={() => setStages(stages.filter((_, i) => i !== index))}
					>
						<ThemeIcon role="delete" class="size-4" />
					</Button>
				{/if}
			</div>
			{#if index > 0}
				<SettingSwitch
					id={`${idPrefix}-unrepost-${index}`}
					label={m.repost_unrepost_previous()}
					description={index === 1 ? m.repost_remove_previous_hint() : undefined}
					checked={stage.unrepost_previous ?? false}
					{disabled}
					onCheckedChange={(checked) => updateStage(index, { unrepost_previous: checked })}
				/>
			{/if}
		</div>
	{/each}
	{#if nextDelay !== undefined}
		<Button
			class="justify-self-start"
			type="button"
			variant="outline"
			size="sm"
			{disabled}
			onclick={addStage}
		>
			<ThemeIcon role="add" class="size-4" />
			{m.repost_add_stage()}
		</Button>
	{:else}
		<p class="text-sm text-muted-foreground">
			{stages.length >= maxRepostStages ? m.repost_stage_limit() : m.repost_last_time()}
		</p>
	{/if}
	<div
		class="grid min-w-0 items-center gap-x-2 gap-y-1.5 @xs:grid-cols-[minmax(6.5rem,1fr)_minmax(0,2fr)]"
	>
		<Label for={`${idPrefix}-deadline`}>{m.repost_stop_after()}</Label>
		<AppSelect
			id={`${idPrefix}-deadline`}
			ariaDescribedBy={`${idPrefix}-deadline-hint`}
			value={String(rule.evaluation_window_seconds)}
			options={timeOptions(rule.evaluation_window_seconds, lastDelay, maxDeadline + 1)}
			{disabled}
			onValueChange={(value) => {
				rule.evaluation_window_seconds = Number(value);
				onChange?.();
			}}
		/>
		<p
			id={`${idPrefix}-deadline-hint`}
			class="col-span-full text-sm text-pretty text-muted-foreground"
		>
			{m.repost_deadline_hint()}
		</p>
	</div>
</fieldset>

<div class="divide-y border-t">
	<SettingSwitch
		id={`${idPrefix}-freshness`}
		label={m.repost_check_freshness()}
		description={m.repost_check_freshness_hint()}
		checked={rule.check_freshness ?? false}
		{disabled}
		onCheckedChange={(checked) => {
			rule.check_freshness = checked;
			onChange?.();
		}}
	/>
	<Disclosure
		bind:open={conditionsOpen}
		summary={m.repost_conditions()}
		summaryClass="[&_span]:whitespace-normal"
	>
		<div class="@container grid min-w-0 gap-3">
			<p class="text-sm text-pretty text-muted-foreground">{m.repost_conditions_hint()}</p>
			<div class="grid min-w-0 gap-3 @xs:grid-cols-2 @2xl:grid-cols-4">
				{#each minimums as [field, label] (field)}
					<div class="grid min-w-0 grid-rows-[1fr_auto] gap-1.5">
						<Label for={`${idPrefix}-${field}`}>{label}</Label>
						<Input
							id={`${idPrefix}-${field}`}
							type="number"
							min="0"
							max="1000000000000"
							step="1"
							placeholder="0"
							value={String(rule[field])}
							{disabled}
							oninput={(event) => setMinimum(field, event.currentTarget)}
						/>
					</div>
				{/each}
			</div>
			{#if minimumCount > 1}
				<AppSelect
					ariaLabel={m.repost_threshold_mode()}
					{disabled}
					value={rule.threshold_mode}
					options={[
						{ value: 'all', label: m.repost_require_all_body() },
						{ value: 'any', label: m.repost_require_any_body() }
					]}
					onValueChange={(mode) => {
						rule.threshold_mode = mode === 'any' ? 'any' : 'all';
						onChange?.();
					}}
				/>
			{/if}
			<SettingSwitch
				id={`${idPrefix}-plateau`}
				label={m.repost_plateau()}
				description={m.repost_plateau_hint()}
				checked={rule.require_plateau}
				{disabled}
				onCheckedChange={(checked) => {
					rule.require_plateau = checked;
					onChange?.();
				}}
			/>
			{#if rule.require_plateau}
				<AppSelect
					ariaLabel={m.repost_unchanged_checks()}
					{disabled}
					value={String(rule.plateau_checks)}
					options={Array.from({ length: 11 }, (_, i) => ({
						value: String(i + 2),
						label: m.repost_check_count({ count: i + 2 })
					}))}
					onValueChange={(value) => {
						rule.plateau_checks = Number(value);
						onChange?.();
					}}
				/>
			{/if}
		</div>
	</Disclosure>
</div>
