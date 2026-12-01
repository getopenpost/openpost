/* Short descriptions of queued and finished exports for the header popover and toasts. */
import { m } from '#lib/paraglide/messages.js';
import type { RenderQueueJob } from '../../export/render-queue-store';
import { formatEstimate } from './export-reasons';

export function jobSettingsText(job: RenderQueueJob): string {
	const format = job.settings.format;
	if (format === 'png-sequence') return m.video_editor_export_format_png_sequence();
	if (format === 'jpeg-sequence') return m.video_editor_export_format_jpeg_sequence();
	if (format === 'webp-sequence') return m.video_editor_export_format_webp_sequence();
	if (format === 'mp3' || format === 'aac' || format === 'wav') return format.toUpperCase();
	return `${format.toUpperCase()} · ${Math.min(job.settings.width, job.settings.height)}p`;
}

/** "Instant · 0.4 s" or "Rendered · 12 s". */
export function jobPathText(job: RenderQueueJob): string {
	const elapsed =
		job.startedAt !== undefined && job.finishedAt !== undefined
			? formatEstimate((job.finishedAt - job.startedAt) / 1000)
			: '';
	const path = job.result?.renderPath;
	const label =
		path === 'instant' || path === 'instant-video'
			? m.video_editor_export_ran_instant()
			: m.video_editor_export_ran_render();
	return elapsed ? `${label} · ${elapsed}` : label;
}

export function jobStatusText(job: RenderQueueJob): string {
	switch (job.status) {
		case 'queued':
			return m.video_editor_queue_status_queued();
		case 'rendering':
			return `${Math.round(job.progress * 100)}%`;
		case 'completed':
			return jobPathText(job);
		case 'failed':
			return m.video_editor_queue_status_failed();
		case 'cancelled':
			return m.video_editor_queue_status_cancelled();
	}
}
