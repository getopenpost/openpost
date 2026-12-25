<!--
	The export outcome in plain words: "Instant export · about 1 s" or
	"Export · about 12 s". Why a full render is needed stays behind Details,
	with the fix for each reason; the one fix people understand without the
	reasons (moving cuts slightly to make it instant) sits beside it.
-->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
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

	let detailsOpen = $state(false);
	const kind = $derived(pending || !plan ? 'pending' : plan.kind);
	const instant = $derived(kind === 'instant' || kind === 'instant-video');
	const estimate = $derived(formatEstimateRounded(seconds));
	const showReasons = $derived(kind === 'render' && reasons.length > 0);
	/** Moving cuts is the one fix that needs no explanation; it gets a link of its own. */
	const quickCuts = $derived(
		kind === 'render' && fixesReachInstant && reasons.length === 1 && reasons[0]?.kind === 'cuts'
			? reasons[0]
			: null
	);
</script>

<section
	class={[
		'rounded-lg border px-3 py-2.5',
		instant
			? 'border-success-foreground/25 bg-success text-success-foreground'
			: 'border-[var(--video-editor-border)] bg-[var(--video-editor-control)]'
	]}
	aria-live="polite"
	data-export-path={kind}
>
	<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
		<p class="flex min-w-0 flex-1 items-center gap-2 text-sm leading-snug">
			{#if kind === 'pending'}
				<ProtectedIcon
					icon="loading"
					class="size-4 shrink-0 animate-spin text-[var(--video-editor-muted)] motion-reduce:animate-none"
				/>
				<span class="text-[var(--video-editor-muted)]">{m.video_editor_export_path_checking()}</span
				>
			{:else if instant}
				<ProtectedIcon icon="success" class="size-4 shrink-0" />
				<span>
					<strong class="font-semibold">{m.video_editor_export_path_instant()}</strong>
					· {m.video_editor_export_about({ time: estimate })}
				</span>
			{:else}
				<ThemeIcon role="video" class="size-4 shrink-0 text-[var(--video-editor-muted)]" />
				<span>
					<strong class="font-semibold">{m.common_export()}</strong>
					<span class="text-[var(--video-editor-muted)]">
						· {m.video_editor_export_about({ time: estimate })}</span
					>
				</span>
			{/if}
		</p>
		{#if quickCuts?.kind === 'cuts'}
			<button
				type="button"
				class="text-xs text-[var(--video-editor-focus)] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--video-editor-focus)] disabled:opacity-50"
				disabled={busyFix !== null}
				data-export-make-instant
				onclick={() => onfix(quickCuts, 0)}
			>
				{#if busyFix === 0}
					<ProtectedIcon
						icon="loading"
						class="me-1 inline size-3 animate-spin motion-reduce:animate-none"
					/>
				{/if}
				{quickCuts.cuts.length === 1
					? m.video_editor_export_make_instant_cut()
					: m.video_editor_export_make_instant_cuts({ count: quickCuts.cuts.length })}
			</button>
		{/if}
		{#if showReasons}
			<button
				type="button"
				class="text-xs text-[var(--video-editor-muted)] underline-offset-2 hover:text-[var(--video-editor-text)] hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--video-editor-focus)]"
				aria-expanded={detailsOpen}
				aria-controls="export-path-details"
				data-export-details
				onclick={() => (detailsOpen = !detailsOpen)}
			>
				{m.common_details()}
			</button>
		{/if}
	</div>
	{#if showReasons && detailsOpen}
		<ul
			id="export-path-details"
			class="mt-2 space-y-1.5 border-t border-[var(--video-editor-border)] pt-2"
		>
			{#each reasons as reason, index (index)}
				{@const offered = reasonFix(reason, context)}
				{@const fix =
					offered &&
					(reason.kind === 'splice' || fixesReachInstant || offered.kind === 'show-on-timeline')
						? offered
						: null}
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
