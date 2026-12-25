import { browser } from '$app/env';
import {
	projectThumbnailPath,
	readBlob,
	requireWorkspaceRoot,
	writeBlob
} from '@openpost/editor-shared/workspace';
import { readCloudProjectPoster, writeCloudProjectPoster } from '../cloud/project-poster-cache';
import { mediaPool } from '../media/pool.svelte';
import {
	createProjectPosterService,
	type ProjectPosterRequestOptions,
	type ProjectPosterTarget
} from './project-poster-service';
import type { Project } from './types';

const SIGNATURE_PREFIX = 'openpost:video-editor:poster:';

const service = createProjectPosterService({
	async render(source, frame, size) {
		const { TimelineFrameRenderer } = await import('../media/render-export');
		// SAFETY: the editor only requests posters for complete projects.
		const renderer = new TimelineFrameRenderer(source as Project, size);
		try {
			renderer.expectUntil(frame);
			await renderer.render(frame);
			return await renderer.canvas.convertToBlob({
				type: 'image/jpeg',
				quality: 0.8
			});
		} finally {
			renderer.dispose();
		}
	},
	mediaReady: (mediaIds) => mediaIds.every((id) => mediaPool.get(id)),
	readSignature(key) {
		try {
			return localStorage.getItem(SIGNATURE_PREFIX + key);
		} catch {
			return null;
		}
	},
	writeSignature(key, signature) {
		try {
			localStorage.setItem(SIGNATURE_PREFIX + key, signature);
		} catch {
			// Without storage the poster is simply checked again next session.
		}
	},
	defer(task, delayMs) {
		if (!browser) return;
		// Wait briefly before scheduling idle poster work so opening a project
		// or immediate scrolling/editing stays responsive.
		const waitMs = delayMs ?? 3000;
		setTimeout(() => {
			if (delayMs === undefined && 'requestIdleCallback' in window) {
				requestIdleCallback(task, { timeout: 5000 });
			} else {
				task();
			}
		}, waitMs);
	}
});

/** Local projects keep `thumbnail.jpg` beside `project.json`, where the start page reads it. */
// fallow-ignore-next-line unused-export -- editor.svelte.ts reads it from a dynamic import namespace, which Fallow does not trace.
export function localProjectPosterTarget(projectId: string): ProjectPosterTarget {
	const root = requireWorkspaceRoot();
	return {
		key: `local:${projectId}`,
		read: () => readBlob(root, projectThumbnailPath(projectId)),
		write: (poster) => writeBlob(root, projectThumbnailPath(projectId), poster)
	};
}

// fallow-ignore-next-line unused-export -- editor.svelte.ts reads it from a dynamic import namespace, which Fallow does not trace.
export function cloudProjectPosterTarget(
	workspaceId: string,
	projectId: string
): ProjectPosterTarget {
	return {
		key: `cloud:${workspaceId}:${projectId}`,
		read: () => readCloudProjectPoster(workspaceId, projectId),
		write: (poster) => writeCloudProjectPoster(workspaceId, projectId, poster)
	};
}

// fallow-ignore-next-line unused-export -- editor.svelte.ts reads it from a dynamic import namespace, which Fallow does not trace.
export function requestProjectPoster(
	target: ProjectPosterTarget,
	project: Project,
	options?: ProjectPosterRequestOptions
): void {
	service.request(target, project, options);
}
