<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { z } from 'zod';
	import { client } from '#lib/api/client.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent
	} from '#lib/query/authorization-boundary.ts';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import SettingSwitch from './setting-switch.svelte';
	import SpreadStage from './spread-stage.svelte';
	import InlineNotice from './inline-notice.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import {
		parseScheduleDateParam,
		workspaceClock,
		workspaceScheduleFromISO,
		workspaceScheduleToISO
	} from './compose/schedule-timezone';
	let {
		publicationIds,
		workspaceId,
		disabled = false
	}: { publicationIds: string[]; workspaceId: string; disabled?: boolean } = $props();
	const itemSchema = z.object({
		publication_id: z.string(),
		expected_revision: z.number(),
		title: z.string().optional(),
		scheduled_at: z.string().optional(),
		preserved: z.boolean(),
		error: z.string().optional()
	});
	const sessionSchema = z.object({
		batchId: z.string(),
		excluded: z.array(z.string()).default([]),
		attempted: z.boolean().default(false),
		timezone: z.string(),
		items: z.array(itemSchema),
		outcomes: z.record(
			z.string(),
			z.object({ state: z.enum(['scheduled', 'failed']), error: z.string().optional() })
		)
	});
	type Item = z.infer<typeof itemSchema>;
	let open = $state(false),
		busy = $state(false),
		error = $state('');
	let startDate = $state(''),
		endDate = $state(''),
		clock = $state('10:00'),
		interval = $state(1),
		useSlots = $state(false);
	let excluded = $state<string[]>([]);
	let attempted = $state(false);
	let invalidDates = $state<string[]>([]);
	let batchId = $state(''),
		timezone = $state('UTC'),
		items = $state<Item[]>([]),
		outcomes = $state<z.infer<typeof sessionSchema>['outcomes']>({});
	const selectionKey = $derived([...publicationIds].sort().join(','));
	const storageKey = $derived(
		`openpost:batch-schedule:${$auth.user?.id}:${workspaceId}:${selectionKey}`
	);
	const remaining = $derived(
		items.filter(
			(item) =>
				!excluded.includes(item.publication_id) &&
				!item.error &&
				outcomes[item.publication_id]?.state !== 'scheduled'
		)
	);
	let restored = '';
	let scopeVersion = 0;
	onDestroy(() => {
		scopeVersion++;
	});
	function scope() {
		const session = captureQueryMutationSession(),
			key = storageKey,
			version = scopeVersion;
		return () =>
			version === scopeVersion && key === storageKey && queryMutationSessionIsCurrent(session);
	}
	$effect(() => {
		const key = storageKey;
		if (restored === key) return;
		restored = key;
		scopeVersion++;
		untrack(() => {
			items = [];
			excluded = [];
			attempted = false;
			invalidDates = [];
			outcomes = {};
			batchId = '';
			error = '';
			busy = false;
			try {
				const parsed = sessionSchema.safeParse(JSON.parse(sessionStorage.getItem(key) ?? '{}'));
				if (parsed.success) {
					({ items, outcomes, batchId, timezone, excluded, attempted } = parsed.data);
				}
			} catch {
				/* Optional device recovery. */
			}
		});
	});
	function persist() {
		try {
			sessionStorage.setItem(
				storageKey,
				JSON.stringify({ batchId, timezone, items, outcomes, excluded, attempted })
			);
		} catch {
			/* Server receipts still prevent duplicate jobs. */
		}
	}
	function show() {
		open = true;
		if (!startDate) {
			const today = workspaceClock(workspaceCtx.settings.timezone || 'UTC').date;
			startDate = today.add({ days: 1 }).toString();
			endDate = today.add({ days: 14 }).toString();
		}
	}
	async function preview() {
		if (busy) return;
		busy = true;
		error = '';
		const current = scope();
		try {
			const [hour, minute] = useSlots ? [0, 0] : clock.split(':').map(Number);
			const result = await client.POST('/publications/batch-schedule/preview', {
				body: {
					workspace_id: workspaceId,
					publication_ids: publicationIds,
					start_date: startDate,
					end_date: endDate,
					hour,
					minute,
					interval_days: useSlots ? 1 : interval,
					use_slots: useSlots
				}
			});
			if (result.error || !result.data) throw new Error(result.error?.detail || m.batch_failed());
			if (!current()) return;
			items = result.data.items ?? [];
			excluded = [];
			attempted = false;
			invalidDates = [];
			timezone = result.data.timezone;
			batchId = crypto.randomUUID();
			outcomes = {};
			persist();
		} catch (cause) {
			if (current()) error = cause instanceof Error ? cause.message : m.batch_failed();
		} finally {
			if (current()) busy = false;
		}
	}
	async function confirm() {
		if (busy || !remaining.length) return;
		attempted = true;
		busy = true;
		error = '';
		const current = scope();
		persist();
		try {
			const result = await client.POST('/publications/batch-schedule/confirm', {
				body: { workspace_id: workspaceId, batch_id: batchId, items: remaining }
			});
			if (result.error || !result.data) throw new Error(result.error?.detail || m.batch_failed());
			if (!current()) return;
			for (const outcome of result.data) outcomes[outcome.publication_id] = outcome;
			persist();
			ui.invalidatePublications(
				{ workspaceId, scopes: ['activity', 'calendar', 'drafts'] },
				{ immediate: true }
			);
		} catch (cause) {
			if (current()) error = cause instanceof Error ? cause.message : m.batch_failed();
		} finally {
			if (current()) busy = false;
		}
	}
	function editPlan() {
		items = [];
		excluded = [];
		attempted = false;
		invalidDates = [];
		outcomes = {};
		batchId = '';
		persist();
	}
	function localDateTime(value: string) {
		const local = workspaceScheduleFromISO(value, timezone);
		return local ? `${local.date.toString()}T${local.time}` : '';
	}
	function changeDate(item: Item, value: string) {
		const [day, clock] = value.split('T');
		const date = parseScheduleDateParam(day);
		const instant = date && workspaceScheduleToISO(date, clock, timezone);
		if (!instant || Date.parse(instant) <= Date.now()) {
			invalidDates = [...new Set([...invalidDates, item.publication_id])];
			error = m.compose_invalid_timezone_time();
			return;
		}
		invalidDates = invalidDates.filter((id) => id !== item.publication_id);
		error = invalidDates.length ? m.compose_invalid_timezone_time() : '';
		item.scheduled_at = instant;
		persist();
	}
	function formatDate(value: string) {
		return new Intl.DateTimeFormat(undefined, {
			dateStyle: 'medium',
			timeStyle: 'short',
			timeZone: timezone
		}).format(new Date(value));
	}
</script>

<Button
	variant="outline"
	size="sm"
	onclick={show}
	disabled={disabled || !publicationIds.length || publicationIds.length > 20}
	>{m.batch_schedule_selected()}</Button
>
<Dialog.Root bind:open>
	<Dialog.Content
		class="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-lg"
		showCloseButton={!busy}
		escapeKeydownBehavior={busy ? 'ignore' : 'close'}
		interactOutsideBehavior={busy ? 'ignore' : 'close'}
	>
		{#if !items.length}
			<SpreadStage
				start={startDate}
				end={endDate}
				every={useSlots ? undefined : interval}
				count={publicationIds.length}
			/>
		{/if}
		<Dialog.Header>
			<Dialog.Title>{m.batch_title()}</Dialog.Title>
			<Dialog.Description class="wrap-anywhere"
				>{publicationIds.length === 1
					? m.common_1_post()
					: m.calendar_day_posts_summary({ count: publicationIds.length })} · {items.length
					? timezone
					: workspaceCtx.settings.timezone || 'UTC'}</Dialog.Description
			>
		</Dialog.Header>
		{#if !items.length}
			<form
				class="flex min-h-0 flex-col gap-4"
				onsubmit={(event) => {
					event.preventDefault();
					void preview();
				}}
			>
				<div class="min-w-0 space-y-3 overflow-y-auto overscroll-contain">
					<div class="grid gap-3 min-[400px]:grid-cols-2">
						<label class="grid min-w-0 gap-1.5 text-sm font-medium"
							>{m.batch_start()}<Input
								type="date"
								bind:value={startDate}
								required
								disabled={busy}
							/></label
						>
						<label class="grid min-w-0 gap-1.5 text-sm font-medium"
							>{m.batch_end()}<Input
								type="date"
								bind:value={endDate}
								min={startDate}
								required
								disabled={busy}
							/></label
						>
					</div>
					<SettingSwitch
						id="batch-use-slots"
						label={m.batch_use_slots()}
						bind:checked={useSlots}
						disabled={busy}
					/>
					{#if !useSlots}
						<div class="grid items-end gap-3 min-[360px]:grid-cols-2">
							<label class="grid min-w-0 gap-1.5 text-sm font-medium"
								>{m.batch_time()}<Input
									type="time"
									bind:value={clock}
									required
									disabled={busy}
								/></label
							>
							<label class="grid min-w-0 gap-1.5 text-sm font-medium"
								>{m.batch_interval()}<Input
									type="number"
									bind:value={interval}
									min={1}
									max={30}
									required
									disabled={busy}
								/></label
							>
						</div>
					{/if}
					<p class="text-sm text-muted-foreground">{m.batch_description()}</p>
					{#if error}<InlineNotice tone="error" message={error} />{/if}
				</div>
				<Dialog.Footer class="shrink-0 flex-row flex-wrap justify-end">
					<Button type="button" variant="ghost" onclick={() => (open = false)} disabled={busy}
						>{m.common_cancel()}</Button
					>
					<Button type="submit" disabled={busy || !publicationIds.length}
						>{busy ? m.common_loading() : m.batch_preview()}</Button
					>
				</Dialog.Footer>
			</form>
		{:else}
			<div class="min-h-0 min-w-0 overflow-y-auto overscroll-contain">
				<ol class="divide-y">
					{#each items as item (item.publication_id)}{@const outcome =
							outcomes[item.publication_id]}
						<li class="space-y-1 py-2 first:pt-0 last:pb-0">
							<label class="flex min-h-11 items-center gap-3 text-sm font-medium wrap-anywhere">
								<Checkbox
									aria-label={`${m.batch_select_post()}: ${item.title || item.publication_id}`}
									checked={!item.error && !excluded.includes(item.publication_id)}
									disabled={busy || !!item.error || outcome?.state === 'scheduled'}
									onCheckedChange={(checked) => {
										excluded = checked
											? excluded.filter((id) => id !== item.publication_id)
											: [...excluded, item.publication_id];
										persist();
									}}
								/>{item.title || item.publication_id}
							</label>

							{#if item.scheduled_at && !item.preserved && !item.error && !attempted}
								<Input
									type="datetime-local"
									aria-label={`${m.batch_time()}: ${item.title || item.publication_id}`}
									value={localDateTime(item.scheduled_at)}
									disabled={busy || excluded.includes(item.publication_id)}
									onchange={(event) => changeDate(item, event.currentTarget.value)}
								/>
							{:else if item.scheduled_at}<p class="text-sm text-muted-foreground">
									{formatDate(item.scheduled_at)}{item.preserved ? ` · ${m.batch_preserved()}` : ''}
								</p>{/if}
							{#if item.error || outcome?.error}<InlineNotice
									tone="error"
									message={item.error || outcome?.error || ''}
								/>{:else if outcome?.state === 'scheduled'}<p class="text-sm" role="status">
									{m.activity_status_scheduled()}
								</p>{/if}
						</li>{/each}
				</ol>
			</div>
			{#if error}<InlineNotice tone="error" message={error} />{/if}
			<Dialog.Footer class="shrink-0">
				<Button variant="ghost" onclick={editPlan} disabled={busy}>{m.batch_edit_dates()}</Button>
				<Button
					onclick={() => void confirm()}
					disabled={busy || invalidDates.some((id) => !excluded.includes(id)) || !remaining.length}
					>{busy ? m.common_loading() : m.batch_confirm()}</Button
				>
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>
