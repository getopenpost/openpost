<script lang="ts">
	import { downloadBlob } from '@openpost/editor-shared/download-blob';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { NetworkChart } from '#lib/analytics-chart.ts';
	import { isAbortError } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import AnalyticsPerformanceChart from './analytics-performance-chart.svelte';
	import InlineNotice from './inline-notice.svelte';

	let {
		networks,
		title,
		value,
		range,
		filename,
		formatValue
	}: {
		networks: NetworkChart;
		title: string;
		/** The headline number, so the image says what the page says. */
		value: string;
		range: string;
		filename: string;
		formatValue: (value: number) => string;
	} = $props();

	let open = $state(false);
	let card = $state<HTMLDivElement>();
	/** The dialog opens at the height the image will have. */
	let cardHeight = $state(0);
	let image = $state<{ file: File; url: string }>();
	let error = $state('');
	let retry = $state(0);

	async function renderPNG(node: HTMLDivElement, name: string) {
		const { domToBlob } = await import('modern-screenshot');
		// Dither lays out the plot on its first ResizeObserver notification.
		await new Promise<void>((resolve) =>
			requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
		);
		if (!node.querySelector('[role="img"] svg')) throw new Error('Chart not ready');
		const blob = await domToBlob(node, {
			scale: 2,
			includeStyleProperties: Array.from(getComputedStyle(node)).filter(
				(key) => !key.startsWith('--')
			),
			font: false,
			fetchFn: async () => 'data:,',
			filter: (child) => !(child instanceof Element && child.matches('table'))
		});
		return new File([blob], name, { type: 'image/png' });
	}

	$effect(() => {
		void retry;
		if (!open || !card) return;
		let disposed = false;
		let url: string | undefined;
		error = '';
		image = undefined;
		renderPNG(card, filename)
			.then((file) => {
				if (disposed) return;
				url = URL.createObjectURL(file);
				image = { file, url };
			})
			.catch(() => {
				if (!disposed) error = m.analytics_chart_png_failed();
			});
		return () => {
			disposed = true;
			if (url) URL.revokeObjectURL(url);
			image = undefined;
		};
	});

	async function share(file: File) {
		error = '';
		try {
			await navigator.share({ files: [file] });
		} catch (cause) {
			if (!isAbortError(cause)) error = m.analytics_chart_share_failed();
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Trigger>
		{#snippet child({ props })}
			<Button
				{...props}
				variant="ghost"
				size="icon-sm"
				class="shrink-0"
				aria-label={m.analytics_chart_share()}
			>
				<ThemeIcon role="share" class="size-4" />
			</Button>
		{/snippet}
	</Dialog.Trigger>
	<Dialog.Content class="sm:max-w-2xl">
		<Dialog.Header>
			<Dialog.Title>{m.analytics_chart_share()}</Dialog.Title>
			<Dialog.Description class="sr-only">{title} · {range}</Dialog.Description>
		</Dialog.Header>
		{#if error}
			<InlineNotice tone="error" message={error}>
				{#snippet actions()}
					{#if !image}
						<Button variant="outline" size="sm" onclick={() => retry++}>{m.common_retry()}</Button>
					{/if}
				{/snippet}
			</InlineNotice>
		{/if}
		{#if image || !error}
			{@const file = image?.file}
			<div
				class="w-full overflow-hidden rounded-md border"
				style:aspect-ratio={cardHeight ? `600 / ${cardHeight}` : '16 / 9'}
			>
				{#if image}
					<img class="size-full" src={image.url} alt="{title} · {range}" />
				{:else}
					<Skeleton class="size-full rounded-none" />
				{/if}
			</div>
			<Dialog.Footer>
				{#if file && navigator.canShare?.({ files: [file] })}
					<Button variant="outline" onclick={() => share(file)}>
						<ThemeIcon role="share" class="size-4" />{m.preview_share()}
					</Button>
				{/if}
				<Button disabled={!file} onclick={() => file && downloadBlob(file, file.name)}>
					<ThemeIcon role="download" class="size-4" />{m.links_download_format({ format: 'PNG' })}
				</Button>
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>

{#if open}
	<!-- Only this fixed-width, non-interactive chart enters the image. -->
	<div class="pointer-events-none fixed inset-0 size-0 overflow-hidden" aria-hidden="true" inert>
		<div
			bind:this={card}
			bind:offsetHeight={cardHeight}
			class="w-[600px] bg-card p-6 text-card-foreground"
			style="font-family: system-ui, sans-serif; --dither-chart-font: system-ui, sans-serif"
		>
			<div class="mb-4 grid grid-cols-[1fr_auto] items-baseline gap-4">
				<div class="min-w-0">
					<p class="text-sm text-muted-foreground">{title}</p>
					<strong class="text-4xl font-semibold tabular-nums">{value}</strong>
				</div>
				<span class="text-sm text-muted-foreground">{range}</span>
			</div>
			<AnalyticsPerformanceChart {networks} label={title} {formatValue} interactive={false} />
		</div>
	</div>
{/if}
