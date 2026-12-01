<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';

	let {
		active,
		playbackRate,
		class: className = ''
	}: { active: boolean; playbackRate: number; class?: string } = $props();

	const reverse = $derived(playbackRate < 0);
	const speed = $derived(Math.abs(playbackRate));
	const key = $derived(reverse ? 'J' : 'L');
	const direction = $derived(reverse ? '◀' : '▶');
	const label = $derived(
		reverse
			? m.video_editor_shuttle_reverse({ speed: String(speed) })
			: m.video_editor_shuttle_forward({ speed: String(speed) })
	);
</script>

{#if active && playbackRate !== 0}
	<Tip {label} side="top">
		{#snippet trigger(props)}
			<output
				{...props}
				aria-live="polite"
				aria-atomic="true"
				class={`inline-flex h-6 min-w-[3.75rem] shrink-0 items-center justify-center gap-1 rounded border px-1.5 font-mono text-[11px] font-semibold tabular-nums select-none ${speed > 1 ? 'border-[var(--video-editor-accent)] bg-[var(--video-editor-accent-soft)] text-[var(--video-editor-accent-strong)]' : 'border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] text-[var(--video-editor-text)]'} ${className}`}
				aria-label={label}
				data-testid="shuttle-indicator"
			>
				<span class="text-[10px] opacity-70">{key}</span>
				<span aria-hidden="true">{direction}</span>
				<span>{speed}×</span>
			</output>
		{/snippet}
	</Tip>
{/if}
