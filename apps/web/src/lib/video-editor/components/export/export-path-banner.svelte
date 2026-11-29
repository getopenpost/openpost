<!--
	The export path, recomputed as settings change: instant, instant video or a
	full render, with up to three reasons and the one-click fix for each.
-->
<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui/button';
	import { ProtectedIcon, ThemeIcon } from '$lib/themes/icons';
	import type { InstantPlan } from '../../export/instant-plan';
	import type { ExportReason } from '../../export/export-fixes';
	import {
		formatEstimateRounded,
		reasonFix,
		reasonText,
		type ReasonContext
	} from './export-reasons';

	let {
		plan,
		pending,
		seconds,
		reasons,
		context,
		busyFix = null,
		fixesReachInstant = true,
		onfix
	}: {
		plan: InstantPlan | undefined;
		pending: boolean;
		/** Estimated export time in seconds. */
		seconds: number;
		reasons: readonly ExportReason[];
		context: ReasonContext;
		busyFix?: number | null;
		/** False when something without a fix renders anyway: only "Show on timeline" stays. */
		fixesReachInstant?: boolean;
		onfix: (reason: ExportReason, index: number) => void;
	} = $props();

	const kind = $derived(pending || !plan ? 'pending' : plan.kind);
	const estimate = $derived(formatEstimateRounded(seconds));
	const audioReason = $derived(
		plan?.kind === 'instant-video' && plan.audioPlan.reasons[0]
			? reasonText({ kind: 'blocker', blocker: plan.audioPlan.reasons[0] }, context, 'audio')
			: ''
	);
</script>

<section
	class={[
		'rounded-lg border px-3 py-2.5',
		kind === 'instant' || kind === 'instant-video'
			? 'border-success-foreground/25 bg-success text-success-foreground'
			: 'border-[var(--video-editor-border)] bg-[var(--video-editor-control)]'
	]}
	aria-live="polite"
	data-export-path={kind}
>
	<div class="flex items-start gap-2">
		{#if kind === 'pending'}
			<ProtectedIcon
				icon="loading"
				class="mt-0.5 size-4 shrink-0 animate-spin text-[var(--video-editor-muted)] motion-reduce:animate-none"
			/>
		{:else if kind === 'render'}
			<ThemeIcon role="video" class="mt-0.5 size-4 shrink-0 text-[var(--video-editor-muted)]" />
		{:else}
			<ProtectedIcon icon="success" class="mt-0.5 size-4 shrink-0" />
		{/if}
		<p class="min-w-0 flex-1 text-sm leading-snug">
			{#if kind === 'pending'}
				<span class="text-[var(--video-editor-muted)]">{m.video_editor_export_path_checking()}</span
				>
			{:else if kind === 'instant'}
				<strong class="font-semibold">{m.video_editor_export_path_instant()}</strong>
				<span> · {m.video_editor_export_path_instant_detail({ time: estimate })}</span>
			{:else if kind === 'instant-video'}
				<strong class="font-semibold">{m.video_editor_export_path_instant_video()}</strong>
				<span>
					· {audioReason
						? m.video_editor_export_path_instant_video_because({ reason: audioReason })
						: m.video_editor_export_path_instant_video_detail()} · {m.video_editor_export_about({
						time: estimate
					})}</span
				>
			{:else}
				<strong class="font-semibold">{m.video_editor_export_path_render()}</strong>
				<span class="text-[var(--video-editor-muted)]">
					· {m.video_editor_export_about({ time: estimate })}</span
				>
			{/if}
		</p>
	</div>
	{#if kind === 'render' && reasons.length > 0}
		<ul class="mt-2 space-y-1.5 border-t border-[var(--video-editor-border)] pt-2">
			{#each reasons as reason, index (index)}
				{@const offered = reasonFix(reason, context)}
				{@const fix =
					offered && (fixesReachInstant || offered.kind === 'show-on-timeline') ? offered : null}
				<li class="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
					<span class="min-w-0 flex-1 text-[var(--video-editor-text)]">
						{reasonText(reason, context)}
					</span>
					{#if fix}
						<Button
							size="sm"
							variant="outline"
							class="h-7 shrink-0 px-2 text-xs"
							disabled={busyFix !== null}
							data-export-fix={fix.kind}
							onclick={() => onfix(reason, index)}
						>
							{#if busyFix === index}
								<ProtectedIcon
									icon="loading"
									class="size-3 animate-spin motion-reduce:animate-none"
								/>
							{/if}
							{fix.label}
						</Button>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</section>
