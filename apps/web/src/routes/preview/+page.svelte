<script lang="ts">
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import AppToast from '#lib/components/app-toast.svelte';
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
	import { loadBundledFontStylesheet } from '#lib/themes/bundled-fonts.ts';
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
	$effect(() => {
		if (
			model?.platform === 'youtube' ||
			model?.platform === 'googlebusiness' ||
			model?.platform === 'linkedin' ||
			model?.platform === 'instagram'
		) {
			void loadBundledFontStylesheet('Roboto').catch(() => undefined);
		}
	});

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
	<div class="flex min-h-dvh min-w-0 flex-col">
		<div
			class="flex flex-wrap items-center justify-between gap-3 border-b bg-background px-3 py-2 text-foreground"
		>
			<strong class="text-sm wrap-anywhere">{pageTitle}</strong>
			<div class="flex min-w-0 flex-wrap items-center gap-3">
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

		<div
			class="flex min-w-0 flex-auto overflow-auto bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
			tabindex="0"
			role="region"
			aria-label={m.compose_preview()}
		>
			<div class="mx-auto shrink-0" style:width={previewWidth ? `${previewWidth}px` : '100%'}>
				<SocialPreviewPage {model} {scheme} labels={previewLabels()} />
			</div>
		</div>
	</div>
	{#if !connected}
		<AppToast
			tone="warning"
			message={m.preview_sync_stopped()}
			description={m.preview_sync_stopped_body()}
		/>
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
