<!--
	Preflight checklist: one sentence per check, green when ready, amber or red
	when something needs attention.
	Adapted from FreeCut (MIT), src/features/export/components/export-preflight-panel.tsx.
-->
<script lang="ts">
	import { m } from '$lib/paraglide/messages';
	import { formatBytes } from '$lib/byte-size';
	import { ProtectedIcon } from '$lib/themes/icons';
	import type { ExportPreflightCheck } from '../../media/export-preflight';
	import { codecLabel } from './export-reasons';

	let {
		checks,
		codec,
		audioCodec,
		format
	}: {
		checks: readonly ExportPreflightCheck[];
		codec: string;
		audioCodec: string | null;
		format: string;
	} = $props();

	/** The banner already states the path; the list carries the rest. */
	const HIDDEN = new Set<ExportPreflightCheck['id']>([
		'instant-export',
		'instant-video',
		'instant-checking'
	]);
	const visible = $derived(checks.filter((check) => !HIDDEN.has(check.id)));

	function message(check: ExportPreflightCheck): string {
		switch (check.id) {
			case 'export-range-ready':
				return m.video_editor_preflight_range_ok({
					frames: String(check.frames ?? 0),
					seconds: (check.seconds ?? 0).toFixed(1)
				});
			case 'media-ready':
				return m.video_editor_preflight_media_ok();
			case 'video-codec-supported':
				return m.video_editor_preflight_codec_ok({ codec: codecLabel(codec) });
			case 'worker-render':
				return m.video_editor_preflight_worker_ok();
			case 'empty-range':
				return m.video_editor_preflight_empty_range();
			case 'no-renderable-content':
				return m.video_editor_preflight_no_content();
			case 'no-audible-content':
				return m.video_editor_preflight_no_audio();
			case 'missing-media':
				return m.video_editor_preflight_missing_media({ count: check.count ?? 0 });
			case 'video-codec-checking':
				return m.video_editor_preflight_codec_checking();
			case 'video-codec-unavailable':
				return m.video_editor_preflight_codec_unavailable({ codec: codecLabel(codec) });
			case 'video-codec-fallback':
				return m.video_editor_preflight_codec_fallback({
					from: codecLabel(check.fromCodec?.toLowerCase()),
					to: codecLabel(check.toCodec?.toLowerCase())
				});
			case 'worker-unavailable-fallback':
				return m.video_editor_preflight_worker_unavailable();
			case 'worker-animated-image-fallback':
				return m.video_editor_preflight_animated_image_fallback();
			case 'worker-audio-context-fallback':
				return m.video_editor_preflight_audio_context_fallback();
			case 'image-encode-checking':
				return m.video_editor_preflight_image_encode_checking();
			case 'image-encode-unavailable':
				return m.video_editor_preflight_image_encode_unavailable();
			case 'subtitle-burn-fallback':
				return m.video_editor_preflight_subtitle_fallback({ format: format.toUpperCase() });
			case 'audio-encoder-checking':
				return m.video_editor_preflight_audio_encoder_checking();
			case 'audio-encoder-unavailable':
				return m.video_editor_preflight_audio_encoder_unavailable({
					codec: (audioCodec ?? '').toUpperCase()
				});
			case 'long-render':
				return m.video_editor_preflight_long_render({ minutes: check.minutes ?? 0 });
			case 'output-too-large':
				return m.video_editor_preflight_too_large({
					size: formatBytes(check.sizeBytes ?? 0, { base: 'iec' }) ?? '-'
				});
			default:
				return '';
		}
	}
</script>

<section aria-labelledby="export-preflight-label">
	<h3 id="export-preflight-label" class="text-xs font-medium">
		{m.video_editor_export_preflight_label()}
	</h3>
	<ul class="mt-2 space-y-1.5" aria-live="polite" data-export-preflight>
		{#each visible as check (check.id)}
			<li class="flex items-start gap-2 text-xs leading-snug" data-severity={check.severity}>
				{#if check.severity === 'ok'}
					<ProtectedIcon icon="success" class="mt-px size-3.5 shrink-0 text-success-foreground" />
				{:else if check.severity === 'error'}
					<ProtectedIcon icon="error" class="mt-px size-3.5 shrink-0 text-destructive" />
				{:else if check.severity === 'warning'}
					<ProtectedIcon icon="warning" class="mt-px size-3.5 shrink-0 text-warning-foreground" />
				{:else if check.id.endsWith('checking')}
					<ProtectedIcon
						icon="loading"
						class="mt-px size-3.5 shrink-0 animate-spin text-[var(--video-editor-muted)] motion-reduce:animate-none"
					/>
				{:else}
					<ProtectedIcon
						icon="info"
						class="mt-px size-3.5 shrink-0 text-[var(--video-editor-muted)]"
					/>
				{/if}
				<span
					class={check.severity === 'error'
						? 'text-destructive'
						: check.severity === 'warning'
							? 'text-warning-foreground'
							: 'text-[var(--video-editor-text)]'}>{message(check)}</span
				>
			</li>
		{/each}
	</ul>
</section>
