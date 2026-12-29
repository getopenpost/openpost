<!-- The week on one image. The server draws it, so what is shown is what is posted, saved and copied. -->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { goto } from '$app/navigation';
	import { downloadBlob } from '@openpost/editor-shared/download-blob';
	import { mediaQueryKeys, type Week } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { Switch } from '@openpost/ui/components/switch';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { resolveAppPath } from '#lib/app-path.ts';
	import SegmentedControl from '@openpost/ui/components/segmented-control';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { keepFirstPost } from '#lib/first-post.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { LivePreview, LivePreviewError } from '#lib/live-preview.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		captureQueryMutationSession,
		settleQueryMutationSession,
		queryMutationSessionIsCurrent
	} from '#lib/query/authorization-boundary.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { cardAltText, cardFirstLine, weekDays, weekPeriod } from './week-story.ts';

	type Options = components['schemas']['WeekCardOptions'];
	type Drawing = { blob: Blob; workspaceId: string; date: string; facts: string[]; change: string };

	let { week, workspaceId, canEdit }: { week: Week; workspaceId: string; canEdit: boolean } =
		$props();

	let shape = $state<Options['shape']>('portrait');
	let appearance = $state<Options['appearance']>(
		document.documentElement.classList.contains('dark') ? 'dark' : 'light'
	);
	const shown = $state({ followers: true, names: true, change: true, mark: true });
	let posting = $state(false);
	let error = $state('');

	const options = $derived<Options>({
		workspace_id: workspaceId,
		date: week.start,
		shape,
		appearance,
		hide_followers: !shown.followers,
		hide_names: !shown.names,
		hide_change: !shown.change,
		hide_mark: !shown.mark,
		locale: getLocaleTag(),
		labels: {
			period: weekPeriod(week),
			seen: m.week_card_post_views(),
			sent: week.sent.value === 1 ? m.week_sent_one() : m.week_sent_many(),
			followers: m.week_card_new_followers(),
			streak: m.week_card_streak(),
			answered: week.answered?.value === 1 ? m.week_answered_one() : m.week_answered_many(),
			versus: week.days < 7 ? m.week_card_versus_partial() : m.week_card_versus(),
			days: weekDays(week, 'narrow')
		}
	});

	let generation = 0;
	const preview = new LivePreview<Drawing>(async (key, signal) => {
		// SAFETY: the only key requested is the JSON of `options`, below.
		const body = JSON.parse(key) as Options;
		const {
			data,
			error: problem,
			response
		} = await client.POST('/analytics/week/card', {
			body,
			signal
		});
		if (!data) throw new LivePreviewError(problem?.detail || m.week_card_failed(), response.status);
		const bytes = Uint8Array.from(atob(data.data_base64), (byte) => byte.charCodeAt(0));
		const blob = new Blob([bytes], { type: data.mime_type });
		return {
			blob,
			workspaceId: body.workspace_id,
			date: body.date ?? '',
			facts: data.facts ?? [],
			change: data.change ?? ''
		};
	});
	onDestroy(() => {
		preview.dispose();
		generation++;
	});
	const key = $derived(JSON.stringify(options));
	$effect(() => {
		generation++;
		error = '';
		posting = false;
		preview.request(key);
	});

	const drawing = $derived(
		preview.current?.workspaceId === workspaceId && preview.current.date === week.start
			? preview.current
			: null
	);
	const previewError = $derived(
		preview.error ? toUserMessage(preview.error, m.week_card_failed()) : ''
	);
	let imageUrl = $state('');
	$effect.pre(() => {
		if (!drawing) return;
		const url = URL.createObjectURL(drawing.blob);
		imageUrl = url;
		return () => URL.revokeObjectURL(url);
	});
	/** The image on screen is the one the switches describe. */
	const ready = $derived(Boolean(drawing) && preview.currentKey === key);
	const altText = $derived(drawing ? cardAltText(week, drawing.facts, drawing.change) : '');
	const canCopy = 'ClipboardItem' in globalThis && Boolean(navigator.clipboard?.write);
	const sizes = { square: [1080, 1080], portrait: [1080, 1350], landscape: [1600, 900] } as const;

	async function post() {
		if (posting || !canEdit || !drawing || !ready) return;
		const requested = generation;
		const workspace = workspaceId;
		const session = captureQueryMutationSession();
		posting = true;
		error = '';
		const line = cardFirstLine(drawing.facts);
		try {
			const {
				data,
				error: problem,
				response
			} = await client.POST('/analytics/week/card/exports', {
				body: { ...options, alt_text: altText }
			});
			if (!settleQueryMutationSession(session, response)) return;
			if (!data) throw problem;
			void queryClient.invalidateQueries({ queryKey: mediaQueryKeys.all(workspace) });
			if (requested !== generation || !canEdit || !ui.startNewPost()) return;
			keepFirstPost(workspaceId, line);
			await goto(
				resolveAppPath(
					`/?workspace_id=${encodeURIComponent(workspaceId)}&media_id=${encodeURIComponent(data.media_id)}`
				)
			);
		} catch (cause) {
			if (requested === generation && queryMutationSessionIsCurrent(session))
				error = toUserMessage(cause, m.week_card_post_failed());
		} finally {
			if (requested === generation) posting = false;
		}
	}

	async function copy() {
		if (!drawing || !ready) return;
		const requested = generation;
		error = '';
		try {
			await navigator.clipboard.write([new ClipboardItem({ 'image/png': drawing.blob })]);
			if (requested === generation) showToast(m.week_card_copied(), 'success');
		} catch {
			if (requested === generation) error = m.week_card_copy_failed();
		}
	}
</script>

{#snippet option(name: keyof typeof shown, label: string)}
	<label
		class="flex min-h-9 items-center justify-between gap-4 text-sm [@media(pointer:coarse)]:min-h-11"
	>
		{label}
		<Switch bind:checked={shown[name]} />
	</label>
{/snippet}

<div class="card">
	<div class="picture" data-shape={shape} aria-busy={preview.pending}>
		{#if drawing}
			<img
				src={imageUrl}
				alt={altText}
				width={sizes[shape][0]}
				height={sizes[shape][1]}
				data-testid="week-card-image"
			/>
		{:else if previewError}
			<InlineNotice tone="error" message={previewError}>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={() => preview.retry()}>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{:else}
			<Skeleton class="size-full" />
		{/if}
	</div>
	<div class="controls">
		<h2 class="text-2xl font-semibold tracking-tight text-balance">{m.week_card_title()}</h2>
		<div class="flex flex-wrap gap-2">
			<SegmentedControl
				label={m.templates_frame()}
				value={shape}
				options={[
					{ value: 'square', label: '1:1' },
					{ value: 'portrait', label: '4:5' },
					{ value: 'landscape', label: '16:9' }
				]}
				onchange={(next) => (shape = next)}
			/>
			<SegmentedControl
				label={m.common_appearance()}
				value={appearance}
				options={[
					{ value: 'light', label: m.sidebar_appearance_light() },
					{ value: 'dark', label: m.common_dark() }
				]}
				onchange={(next) => (appearance = next)}
			/>
		</div>
		<div>
			{#if (week.growth?.gained ?? 0) > 0}
				{@render option('followers', m.analytics_summary_followers())}
			{/if}
			{@render option('names', m.week_card_names())}
			{@render option('change', m.week_card_change())}
			{@render option('mark', m.week_card_mark())}
		</div>
		{#if error || (drawing && previewError)}
			<InlineNotice tone="error" message={error || previewError}>
				{#snippet actions()}
					{#if !error}
						<Button variant="outline" size="sm" onclick={() => preview.retry()}>
							{m.common_retry()}
						</Button>
					{/if}
				{/snippet}
			</InlineNotice>
		{/if}
		<div class="actions flex flex-wrap gap-2">
			{#if canEdit}
				<Button variant="outline" aria-busy={posting} disabled={!ready || posting} onclick={post}>
					<ThemeIcon role="send" class="size-4" />{m.week_card_post()}
				</Button>
			{/if}
			<Button
				variant="ghost"
				disabled={!ready}
				onclick={() => drawing && downloadBlob(drawing.blob, `week-${week.start}.png`)}
			>
				<ThemeIcon role="download" class="size-4" />{m.common_download()}
			</Button>
			{#if canCopy}
				<Button variant="ghost" disabled={!ready} onclick={copy}>
					<ThemeIcon role="copy" class="size-4" />{m.week_card_copy()}
				</Button>
			{/if}
		</div>
	</div>
</div>

<style>
	.card {
		display: grid;
		gap: 1.5rem;
		align-items: center;
	}
	.picture {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		margin-inline: auto;
	}
	.picture[data-shape='square'] {
		max-width: 28rem;
		aspect-ratio: 1;
	}
	.picture[data-shape='portrait'] {
		max-width: 25rem;
		aspect-ratio: 4 / 5;
	}
	.picture[data-shape='landscape'] {
		max-width: 38rem;
		aspect-ratio: 16 / 9;
	}
	img {
		width: 100%;
		height: 100%;
		border-radius: var(--radius-md);
		object-fit: contain;
		box-shadow: 0 0 0 1px var(--border);
	}
	.controls {
		display: flex;
		min-width: 0;
		flex-direction: column;
		gap: 1rem;
	}
	/* Stacked, posting comes right under the image. */
	@container (max-width: 43.999rem) {
		.actions {
			order: -1;
		}
	}
	@container (min-width: 44rem) {
		.card {
			grid-template-columns: minmax(0, 1fr) 22rem;
			gap: 3rem;
		}
	}
</style>
