<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { formatBytes as formatByteSize } from '#lib/byte-size.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { ProtectedIcon } from '#lib/themes/icons/index.ts';
	import {
		clearLocalModelCache,
		inspectAllLocalModelCaches,
		type LocalModelCacheSummary
	} from '#lib/video-editor/local-ai/model-cache.ts';
	import { localModelFeatureLabel } from '#lib/video-editor/local-ai/model-i18n.ts';
	import { preferredModelBackend } from '#lib/video-editor/local-ai/model-manifest.ts';
	import {
		inspectLocalAiRuntimes,
		unloadAllLocalAiRuntimes
	} from '#lib/video-editor/local-ai/runtime-registry.ts';
	import { onMount } from 'svelte';

	let loading = $state(true);
	let summaries = $state.raw<LocalModelCacheSummary[]>([]);
	let clearingId = $state<string | null>(null);
	let loadedRuntimeCount = $state(0);
	let unloadingRuntimes = $state(false);
	let runtimeMessage = $state('');
	let cacheMessage = $state('');
	const downloaded = $derived(summaries.filter((summary) => summary.downloaded));
	const totalBytes = $derived(downloaded.reduce((sum, summary) => sum + summary.totalBytes, 0));
	const backend = preferredModelBackend();

	function formatBytes(bytes: number): string {
		return formatByteSize(bytes, { base: 'si' }) ?? '—';
	}

	function statusLine(summary: LocalModelCacheSummary): string {
		const feature = localModelFeatureLabel(summary.entry.feature);
		if (summary.inspectionState !== 'ready')
			return `${feature} · ${m.video_editor_models_load_failed()}`;
		if (summary.downloaded) {
			return `${feature} · ${
				summary.sizeStatus === 'unavailable'
					? m.video_editor_models_cached()
					: formatBytes(summary.totalBytes)
			}`;
		}
		return `${feature} · ${m.video_editor_models_not_downloaded_size({
			size: formatBytes(summary.entry.downloadBytes[backend])
		})}`;
	}

	async function refresh(): Promise<void> {
		loading = true;
		try {
			summaries = await inspectAllLocalModelCaches();
			loadedRuntimeCount = inspectLocalAiRuntimes().filter((runtime) => runtime.loaded).length;
		} finally {
			loading = false;
		}
	}

	onMount(() => {
		void refresh();
	});

	async function unloadRuntimes(): Promise<void> {
		if (unloadingRuntimes || loadedRuntimeCount === 0) return;
		unloadingRuntimes = true;
		runtimeMessage = '';
		try {
			const result = await unloadAllLocalAiRuntimes();
			runtimeMessage =
				result.failures.length > 0
					? m.video_editor_local_models_unload_failed()
					: m.video_editor_local_models_unloaded({ count: result.unloadedIds.length });
		} finally {
			unloadingRuntimes = false;
			loadedRuntimeCount = inspectLocalAiRuntimes().filter((runtime) => runtime.loaded).length;
		}
	}

	async function remove(targets: readonly LocalModelCacheSummary[], id: string): Promise<void> {
		if (clearingId) return;
		clearingId = id;
		cacheMessage = '';
		try {
			for (const summary of targets) await clearLocalModelCache(summary.entry);
		} catch {
			cacheMessage = m.video_editor_models_remove_failed();
		} finally {
			clearingId = null;
			await refresh();
		}
	}
</script>

<div class="space-y-2" aria-live="polite" data-testid="local-models">
	<div class="flex items-center gap-2 text-xs">
		<span class="min-w-0 flex-1 text-[var(--video-editor-muted)]">
			{m.video_editor_models_total({ size: formatBytes(totalBytes) })}
		</span>
		<Tip label={m.video_editor_local_models_loaded({ count: loadedRuntimeCount })}>
			{#snippet trigger(props)}
				<Button
					{...props}
					size="xs"
					variant="ghost"
					disabled={unloadingRuntimes || loadedRuntimeCount === 0}
					onclick={() => void unloadRuntimes()}
				>
					{unloadingRuntimes
						? m.video_editor_local_models_unloading()
						: m.video_editor_local_models_unload()}
				</Button>
			{/snippet}
		</Tip>
		<Button
			size="xs"
			variant="ghost"
			disabled={clearingId !== null || downloaded.length === 0}
			onclick={() => void remove(downloaded, 'all')}
		>
			{clearingId === 'all'
				? m.video_editor_local_models_removing()
				: m.video_editor_models_remove_all()}
		</Button>
	</div>
	{#if runtimeMessage}
		<p class="text-xs text-[var(--video-editor-muted)]" role="status">{runtimeMessage}</p>
	{/if}
	{#if cacheMessage}
		<p class="text-xs text-[var(--video-editor-danger)]" role="alert">{cacheMessage}</p>
	{/if}
	{#if loading && summaries.length === 0}
		<div class="flex items-center gap-2 py-2 text-xs text-[var(--video-editor-muted)]">
			<ProtectedIcon icon="loading" class="size-3.5 animate-spin motion-reduce:animate-none" />
			{m.video_editor_local_models_checking()}
		</div>
	{:else}
		<ul class="divide-y divide-[var(--video-editor-border)]">
			{#each summaries as summary (summary.entry.id)}
				<li class="flex min-h-9 items-center gap-2 py-1">
					<div class="min-w-0 flex-1">
						<div class="truncate text-xs text-[var(--video-editor-text)]">{summary.entry.name}</div>
						<div class="truncate text-xs text-[var(--video-editor-muted)]">
							{statusLine(summary)}
						</div>
					</div>
					{#if summary.downloaded}
						<Button
							size="xs"
							variant="ghost"
							disabled={clearingId !== null}
							onclick={() => void remove([summary], summary.entry.id)}
						>
							{clearingId === summary.entry.id
								? m.video_editor_local_models_removing()
								: m.video_editor_models_remove()}
						</Button>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</div>
