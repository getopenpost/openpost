<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { page } from '$app/state';
	import {
		SocialPreviewPage,
		platformNames,
		type PreviewModel,
		type PreviewScheme
	} from '@openpost/social-preview';
	import { Button } from '@openpost/ui/components/button';
	import SegmentedControl from '@openpost/ui/components/segmented-control';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import { previewLabels } from '#lib/preview-labels.ts';
	import { channelName } from '#lib/preview-window.ts';
	import { m } from '#lib/paraglide/messages.js';

	type PreviewChannelMessage =
		| { type: 'ready' }
		| { type: 'snapshot'; model: PreviewModel }
		| { type: 'disconnected' }
		| { type: 'closed' };

	let model = $state<PreviewModel | null>(null);
	let connected = $state(false);
	let invalid = $state(false);
	let previewWidth = $state<number | null>(null);
	let scheme = $state<PreviewScheme>('system');
	let channel: BroadcastChannel | null = null;
	const pageTitle = $derived(
		model
			? m.preview_window_title({ platform: platformNames[model.platform] })
			: m.compose_preview()
	);

	onMount(() => {
		const token = page.url.searchParams.get('token');
		if (!token || typeof BroadcastChannel === 'undefined') {
			invalid = true;
			return;
		}
		channel = new BroadcastChannel(channelName(token));
		channel.onmessage = (event: MessageEvent<PreviewChannelMessage>) => {
			if (event.data?.type === 'disconnected') {
				connected = false;
				return;
			}
			if (event.data?.type !== 'snapshot' || !event.data.model) return;
			model = event.data.model;
			connected = true;
		};
		channel.postMessage({ type: 'ready' } satisfies PreviewChannelMessage);
		const markDisconnected = () => {
			connected = false;
		};
		window.addEventListener('pagehide', markDisconnected);
		return () => {
			window.removeEventListener('pagehide', markDisconnected);
			channel?.postMessage({ type: 'closed' } satisfies PreviewChannelMessage);
			channel?.close();
		};
	});
</script>

<svelte:head>
	<title>{pageTitle}</title>
	<meta name="robots" content="noindex,nofollow" />
</svelte:head>

{#if invalid}
	<StandaloneShell title={m.compose_preview()} description={m.preview_invalid_link()} logoHref="/">
		<Button variant="focal" class="w-full" href={resolve('/')}
			>{m.video_editor_open_composer()}</Button
		>
	</StandaloneShell>
{:else if model}
	<div
		class="flex flex-wrap items-center justify-between gap-3 border-b bg-background px-3 py-2 text-foreground"
	>
		<strong class="text-sm">{pageTitle}</strong>
		<div class="flex flex-wrap items-center gap-3">
			<SegmentedControl
				label={m.preview_width()}
				value={String(previewWidth ?? 'fit')}
				options={[
					{ value: 'fit', label: m.preview_fit() },
					...[320, 390, 768, 1200].map((width) => ({ value: String(width), label: `${width}px` }))
				]}
				onchange={(value) => (previewWidth = value === 'fit' ? null : Number(value))}
			/>
			<SegmentedControl
				label={m.common_appearance()}
				value={scheme}
				options={[
					{ value: 'system', label: m.sidebar_appearance_system() },
					{ value: 'light', label: m.sidebar_appearance_light() },
					{ value: 'dark', label: m.common_dark() }
				] as const}
				onchange={(value) => (scheme = value)}
			/>
		</div>
	</div>
	<!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users can focus this scroll region to pan a preview wider than the window.) -->

	<div class="preview-stage" tabindex="0" role="region" aria-label={m.compose_preview()}>
		<div class="preview-frame" style:width={previewWidth ? `${previewWidth}px` : '100%'}>
			<SocialPreviewPage {model} {scheme} labels={previewLabels()} />
		</div>
	</div>
	{#if !connected}
		<div class="preview-disconnected" role="status">
			<ThemeIcon role="plugin" />
			<span>
				<strong>{m.preview_sync_stopped()}</strong>
				<small>{m.preview_sync_stopped_body()}</small>
			</span>
		</div>
	{/if}
{:else}
	<div role="status" aria-live="polite">
		<StandaloneShell
			title={m.preview_waiting()}
			description={m.preview_waiting_body()}
			logoHref="/"
		/>
	</div>
{/if}

<style>
	.preview-stage {
		min-height: calc(100dvh - 3.5rem);
		overflow: auto;
		background: var(--muted);
	}
	.preview-stage:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: -2px;
	}
	.preview-frame {
		margin-inline: auto;
		min-height: calc(100dvh - 3.5rem);
	}
	.preview-disconnected {
		position: fixed;
		z-index: 100;
		inset-inline-end: 1rem;
		bottom: 1rem;
		display: flex;
		max-width: min(24rem, calc(100vw - 2rem));
		align-items: center;
		gap: 0.65rem;
		border: 1px solid var(--border);
		border-radius: var(--theme-radius-md);
		background: var(--popover);
		color: var(--popover-foreground);
		box-shadow: var(--theme-shadow-popover);
		padding: 0.75rem 0.85rem;
		font-family: var(--theme-font-sans);
	}

	.preview-disconnected > :global(svg) {
		width: 1.1rem;
		height: 1.1rem;
		flex: 0 0 auto;
		color: var(--muted-foreground);
	}

	.preview-disconnected span {
		display: grid;
		gap: 0.1rem;
	}

	.preview-disconnected strong {
		font-size: 0.875rem;
	}

	.preview-disconnected small {
		color: var(--muted-foreground);
		font-size: 0.8125rem;
		line-height: 1.35;
	}
</style>
