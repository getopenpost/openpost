import { startProfileSpan } from '#lib/performance/profiling.ts';

export type ImageEditorMetricName =
	| 'document_load'
	| 'canvas_ready'
	| 'autosave'
	| 'preview_generation'
	| 'export'
	| 'background_removal';

export function startImageEditorMetric(
	name: ImageEditorMetricName
): (outcome?: 'success' | 'error') => void {
	const finishProfile = startProfileSpan('Image Editor', name);
	const startedAt = globalThis.performance?.now() ?? Date.now();
	return (outcome = 'success') => {
		finishProfile?.();
		const duration = Math.max(0, (globalThis.performance?.now() ?? Date.now()) - startedAt);
		globalThis.dispatchEvent?.(
			new CustomEvent('openpost:image-editor-metric', {
				detail: { name, outcome, duration_ms: Math.round(duration) }
			})
		);
	};
}
