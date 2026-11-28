import { createLogger } from '@openpost/editor-shared/workspace';
import {
	posterNeedsRegeneration,
	projectPosterFrame,
	projectPosterMediaIds,
	projectPosterSignature,
	projectPosterSize,
	type PosterSource
} from './project-poster';

const logger = createLogger('ProjectPoster');
const RETRY_DELAY_MS = 3000;
const MAX_RETRIES = 5;

/** Where one project's poster image lives. */
export interface ProjectPosterTarget {
	/** Unique per storage, workspace and project. */
	key: string;
	read(): Promise<Blob | null>;
	write(poster: Blob): Promise<void>;
}

export interface ProjectPosterDependencies {
	render(
		source: PosterSource,
		frame: number,
		size: { width: number; height: number }
	): Promise<Blob>;
	/** Whether every source on the poster frame is loaded. */
	mediaReady(mediaIds: readonly string[]): boolean;
	readSignature(key: string): string | null;
	writeSignature(key: string, signature: string): void;
	/** Run `task` when the browser is idle, or after `delayMs` when given. */
	defer(task: () => void, delayMs?: number): void;
}

export interface ProjectPosterRequestOptions {
	/** Posters never render while this is true; the request is retried shortly after. */
	busy?: () => boolean;
}

interface PendingPoster {
	target: ProjectPosterTarget;
	source: PosterSource;
	options: ProjectPosterRequestOptions;
}

/**
 * Keeps each project's poster current without work on the save path: a
 * request costs one signature, and the poster is rendered at idle time only
 * when the content that determines it changed or the stored image is gone.
 */
export function createProjectPosterService(dependencies: ProjectPosterDependencies) {
	const known = new Map<string, string>();
	const pending = new Map<string, PendingPoster>();
	const running = new Set<string>();

	async function generate(key: string, attempt: number): Promise<void> {
		const request = pending.get(key);
		if (!request) return;
		if (request.options.busy?.()) {
			if (attempt < MAX_RETRIES) {
				dependencies.defer(() => void generate(key, attempt + 1), RETRY_DELAY_MS);
			} else {
				// The next save asks again.
				pending.delete(key);
			}
			return;
		}
		pending.delete(key);
		const signature = projectPosterSignature(request.source);
		if (!signature || known.get(key) === signature) return;
		running.add(key);
		try {
			const storedSignature = dependencies.readSignature(key);
			const posterExists =
				storedSignature === signature ? (await request.target.read()) !== null : false;
			if (!posterNeedsRegeneration(signature, { storedSignature, posterExists })) {
				known.set(key, signature);
				return;
			}
			const timeline = request.source.timeline;
			const frame = projectPosterFrame(timeline);
			if (frame === null || !dependencies.mediaReady(projectPosterMediaIds(timeline))) return;
			const { width, height } = request.source.metadata;
			const poster = await dependencies.render(
				request.source,
				frame,
				projectPosterSize(width, height)
			);
			await request.target.write(poster);
			dependencies.writeSignature(key, signature);
			known.set(key, signature);
		} catch (error) {
			logger.warn(`Could not update the poster of ${key}`, error);
		} finally {
			running.delete(key);
			if (pending.has(key)) dependencies.defer(() => void generate(key, 0));
		}
	}

	return {
		/** Ask for the poster of `source` to be current; the latest request per project wins. */
		request(
			target: ProjectPosterTarget,
			source: PosterSource,
			options: ProjectPosterRequestOptions = {}
		): void {
			const signature = projectPosterSignature(source);
			if (!signature || known.get(target.key) === signature) return;
			const queued = pending.has(target.key);
			pending.set(target.key, { target, source, options });
			if (!queued && !running.has(target.key))
				dependencies.defer(() => void generate(target.key, 0));
		}
	};
}
