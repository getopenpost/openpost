<script lang="ts">
	import { downloadBlob } from '@openpost/editor-shared/download-blob';
	import { Button } from '@openpost/ui/components/button';
	import { Label } from '@openpost/ui/components/label';
	import * as Popover from '@openpost/ui/components/popover';
	import * as Select from '@openpost/ui/components/select';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { client } from '#lib/api/client.ts';
	import type { paths } from '#lib/api/types.js';
	import AsyncActionButton from '#lib/components/async-action-button.svelte';
	import FileSheet from '#lib/components/file-sheet.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { m } from '#lib/paraglide/messages.js';

	type ExportQuery = NonNullable<paths['/analytics/export']['get']['parameters']['query']>;
	type ExportFormat = 'csv' | 'xlsx' | 'json';
	type GroupBy = 'post' | 'day' | 'week' | 'month' | 'platform' | 'account';

	/** Downloads what the page shows: its range and accounts, in Workspace time. */
	let {
		workspaceId,
		days,
		from = '',
		to = '',
		rangeLabel,
		accountIds,
		accountLabel,
		timezone,
		includesYouTube,
		disabled = false,
		requestExport = (query) =>
			client.GET('/analytics/export', { params: { query }, parseAs: 'blob' })
	}: {
		workspaceId: string;
		days: number;
		from?: string;
		to?: string;
		rangeLabel: string;
		/** Empty exports every account. */
		accountIds: string[];
		accountLabel: string;
		timezone: string;
		includesYouTube: boolean;
		disabled?: boolean;
		/** Fetches the file. Tests inject a fake. */
		requestExport?: (
			query: ExportQuery
		) => Promise<{ data?: unknown; error?: unknown; response: Response }>;
	} = $props();

	let open = $state(false);
	let format = $state<ExportFormat>('csv');
	let groupBy = $state<GroupBy>('day');
	let exporting = $state(false);
	let error = $state('');

	const formats = $derived([
		{ value: 'csv' as const, label: m.analytics_export_format_csv() },
		{ value: 'xlsx' as const, label: m.analytics_export_format_xlsx() },
		{ value: 'json' as const, label: m.common_json() }
	]);
	const groups = $derived<Record<GroupBy, string>>({
		day: m.analytics_export_group_day(),
		week: m.analytics_export_group_week(),
		month: m.analytics_export_group_month(),
		post: m.analytics_export_group_post(),
		platform: m.analytics_export_group_platform(),
		account: m.common_account()
	});

	function filenameFrom(response: Response) {
		const match = /filename="?([^";]+)"?/i.exec(response.headers.get('content-disposition') ?? '');
		const range = from && to ? `${from}_${to}` : days === 0 ? 'all-time' : `last-${days}-days`;
		return match?.[1] ?? `openpost-analytics-${range}.${format}`;
	}

	async function download() {
		if (exporting || !workspaceId) return;
		exporting = true;
		error = '';
		try {
			const result = await requestExport({
				workspace_id: workspaceId,
				days,
				from: from || undefined,
				to: to || undefined,
				account_ids: accountIds.join(',') || undefined,
				format,
				timezone,
				group_by: groupBy,
				dataset: 'report'
			});
			if (result.error || !(result.data instanceof Blob))
				throw new Error('analytics export failed');
			downloadBlob(result.data, filenameFrom(result.response));
			open = false;
		} catch {
			error = m.analytics_export_failed();
		} finally {
			exporting = false;
		}
	}
</script>

<Popover.Root bind:open onOpenChange={(value) => value && (error = '')}>
	<Popover.Trigger>
		{#snippet child({ props })}
			<Button
				{...props}
				variant="outline"
				size="icon-sm"
				class="shrink-0"
				aria-label={m.common_export()}
				{disabled}
				data-testid="analytics-export"
			>
				<ThemeIcon role="download" class="size-4" />
			</Button>
		{/snippet}
	</Popover.Trigger>
	<Popover.Content
		align="end"
		class="w-[min(20rem,calc(100vw-1rem))] space-y-4"
		aria-label={m.analytics_export_title()}
	>
		<div>
			<h2 class="text-sm font-semibold">{m.analytics_export_title()}</h2>
			<p class="mt-0.5 truncate text-xs text-muted-foreground">{rangeLabel} · {accountLabel}</p>
		</div>
		<div class="grid grid-cols-3 gap-2" role="group" aria-label={m.video_editor_export_container()}>
			{#each formats as option (option.value)}
				<button
					type="button"
					class="format"
					aria-pressed={format === option.value}
					onclick={() => (format = option.value)}
				>
					<FileSheet kind={option.value} />
					<span class="text-xs leading-4 font-medium">{option.label}</span>
				</button>
			{/each}
		</div>
		<div class="flex items-center justify-between gap-3">
			<Label for="analytics-export-group">{m.analytics_export_group_by()}</Label>
			<Select.Root
				type="single"
				value={groupBy}
				onValueChange={(value) => (groupBy = value as GroupBy)}
			>
				<Select.Trigger id="analytics-export-group" class="w-32">{groups[groupBy]}</Select.Trigger>
				<Select.Content>
					{#each Object.entries(groups) as [value, label] (value)}
						<Select.Item {value}>{label}</Select.Item>
					{/each}
				</Select.Content>
			</Select.Root>
		</div>
		{#if includesYouTube}
			<p class="text-xs leading-5 text-muted-foreground">
				{m.analytics_youtube_separate()}
				{m.analytics_export_youtube_retention()}
				<a
					href="https://openpo.st/terms#youtube-data-exports"
					target="_blank"
					rel="noopener noreferrer"
					class="underline underline-offset-2">{m.analytics_export_youtube_terms()}</a
				>
			</p>
		{/if}
		{#if error}<InlineNotice tone="error" message={error} />{/if}
		<AsyncActionButton
			label={m.common_download()}
			icon="download"
			class="w-full"
			disabled={!workspaceId}
			onclick={download}
		/>
	</Popover.Content>
</Popover.Root>

<style>
	.format {
		display: grid;
		justify-items: center;
		align-content: start;
		gap: 0.5rem;
		padding: 0.75rem 0.25rem 0.625rem;
		border: 1px solid var(--border);
		border-radius: 0.625rem;
		color: var(--muted-foreground);
		text-align: center;
	}
	.format:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.format[aria-pressed='true'] {
		border-color: var(--foreground);
		background: var(--muted);
		color: var(--foreground);
	}
	@media (hover: hover) {
		.format:hover {
			color: var(--foreground);
		}
	}
</style>
