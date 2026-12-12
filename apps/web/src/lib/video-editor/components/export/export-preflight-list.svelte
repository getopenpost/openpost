<!--
	Export problems: only the checks that fail or need attention, in plain
	words, each with its fix when it has one. Nothing renders when all is well.
	Adapted from FreeCut (MIT), src/features/export/components/export-preflight-panel.tsx.
-->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import { formatMediaDuration } from '../../media/library-view';
	import { formatBytes } from '#lib/byte-size.ts';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import type { ExportPreflightCheck } from '../../media/export-preflight';
	import { codecLabel } from './export-reasons';

	let {
		checks,
		codec,
		audioCodec,
		format,
		fps,
		fixing = false,
		ontrimaudio
	}: {
		checks: readonly ExportPreflightCheck[];
		codec: string;
		audioCodec: string | null;
		format: string;
		fps: number;
		fixing?: boolean;
		/** Ends audio that plays past the picture; omitted when the timeline cannot change. */
		ontrimaudio?: () => void;
	} = $props();

	/**
	 * Problems people can act on. Passing checks, "checking…" states (the banner
	 * spins meanwhile) and internal fallbacks the export handles on its own stay
	 * out of sight.
	 */
	const SILENT = new Set<ExportPreflightCheck['id']>([
		'video-codec-fallback',
		'worker-animated-image-fallback'
	]);
	const problems = $derived(
		checks.filter(
			(check) =>
				(check.severity === 'error' || check.severity === 'warning') && !SILENT.has(check.id)
		)
	);

	function clock(frame: number | undefined): string {
		return formatMediaDuration((frame ?? 0) / Math.max(1, fps));
	}

	function message(check: ExportPreflightCheck): string {
		switch (check.id) {
			case 'empty-range':
				return m.video_editor_preflight_empty_range();
			case 'no-renderable-content':
				return m.video_editor_preflight_no_content();
			case 'no-audible-content':
				return m.video_editor_preflight_no_audio();
			case 'missing-media':
				return m.video_editor_preflight_missing_media({ count: check.count ?? 0 });
			case 'video-codec-unavailable':
				return m.video_editor_preflight_codec_unavailable({ codec: codecLabel(codec) });
			case 'image-encode-unavailable':
				return m.video_editor_preflight_image_encode_unavailable();
			case 'subtitle-burn-fallback':
				return m.video_editor_preflight_subtitle_fallback({ format: format.toUpperCase() });
			case 'audio-encoder-unavailable':
				return m.video_editor_preflight_audio_encoder_unavailable({
					codec: (audioCodec ?? '').toUpperCase()
				});
			case 'long-render':
				return m.video_editor_preflight_long_render({ minutes: check.minutes ?? 0 });
			case 'audio-past-picture':
				return m.video_editor_preflight_audio_past_picture({
					picture: clock(check.pictureEnd),
					audio: clock(check.audioEnd)
				});
			case 'output-too-large':
				return m.video_editor_preflight_too_large({
					size: formatBytes(check.sizeBytes ?? 0, { base: 'iec' }) ?? '-'
				});
			default:
				return '';
		}
	}
</script>

{#if problems.length > 0}
	<ul
		class="mt-3 space-y-1.5"
		aria-label={m.video_editor_export_preflight_label()}
		data-export-preflight
	>
		{#each problems as check (check.id)}
			<li class="flex items-start gap-2 text-xs leading-snug" data-severity={check.severity}>
				{#if check.severity === 'error'}
					<ProtectedIcon icon="error" class="mt-px size-3.5 shrink-0 text-destructive" />
				{:else}
					<ProtectedIcon icon="warning" class="mt-px size-3.5 shrink-0 text-warning-foreground" />
				{/if}
				<span class={check.severity === 'error' ? 'text-destructive' : 'text-warning-foreground'}
					>{message(check)}</span
				>
				{#if check.id === 'audio-past-picture' && ontrimaudio}
					<Button
						size="sm"
						variant="outline"
						class="ms-auto h-7 shrink-0 px-2 text-xs"
						disabled={fixing}
						onclick={ontrimaudio}
					>
						{m.video_editor_trim_audio_to_picture({ time: clock(check.pictureEnd) })}
					</Button>
				{/if}
			</li>
		{/each}
	</ul>
{/if}
