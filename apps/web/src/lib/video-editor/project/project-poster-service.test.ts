import { describe, expect, it } from 'vitest';
import {
	createProjectPosterService,
	type ProjectPosterDependencies,
	type ProjectPosterTarget
} from './project-poster-service';
import type { PosterSource } from './project-poster';
import type { TimelineItem } from './types';

function clip(overrides: Partial<TimelineItem> = {}): TimelineItem {
	// SAFETY: fixtures are video clips; the overrides only set fields of that variant.
	return {
		id: 'clip',
		trackId: 'v1',
		from: 0,
		durationInFrames: 90,
		label: 'clip',
		type: 'video',
		mediaId: 'media',
		...overrides
	} as TimelineItem;
}

function project(items: TimelineItem[] = [clip()]): PosterSource {
	return {
		metadata: { width: 1080, height: 1920 },
		timeline: {
			tracks: [
				{
					id: 'v1',
					name: 'V1',
					height: 60,
					locked: false,
					visible: true,
					muted: false,
					solo: false,
					order: 0
				}
			],
			items
		}
	};
}

function harness(
	options: { mediaReady?: (ids: readonly string[]) => boolean; storedPoster?: boolean } = {}
) {
	const queue: Array<() => void> = [];
	const signatures = new Map<string, string>();
	const rendered: Array<{
		frame: number;
		size: { width: number; height: number };
	}> = [];
	const stored: Blob[] = options.storedPoster ? [new Blob(['poster'])] : [];
	const dependencies: ProjectPosterDependencies = {
		async render(_source, frame, size) {
			rendered.push({ frame, size });
			return new Blob(['poster'], { type: 'image/jpeg' });
		},
		mediaReady: options.mediaReady ?? (() => true),
		readSignature: (key) => signatures.get(key) ?? null,
		writeSignature: (key, signature) => void signatures.set(key, signature),
		defer: (task) => void queue.push(task)
	};
	const target: ProjectPosterTarget = {
		key: 'local:p1',
		read: async () => stored.at(-1) ?? null,
		write: async (poster) => void stored.push(poster)
	};
	async function flush(): Promise<void> {
		while (queue.length > 0) {
			queue.shift()?.();
			await new Promise((resolve) => setTimeout(resolve, 0));
		}
	}
	return {
		service: createProjectPosterService(dependencies),
		target,
		rendered,
		stored,
		queue,
		flush,
		signatures
	};
}

describe('project poster service', () => {
	it('writes the first visible frame at idle time without waiting for later sources', async () => {
		const { service, target, rendered, stored, queue, flush } = harness({
			mediaReady: (ids) => ids.every((id) => id === 'media')
		});
		service.request(
			target,
			project([
				clip({ id: 'audio', type: 'audio', mediaId: 'sound' }),
				clip({ id: 'disabled', disabled: true, mediaId: 'off' }),
				clip({ from: 30 }),
				clip({ id: 'later', from: 150, mediaId: 'later' })
			])
		);
		expect(rendered).toHaveLength(0);
		expect(queue).toHaveLength(1);
		await flush();
		expect(rendered).toEqual([{ frame: 30, size: { width: 270, height: 480 } }]);
		expect(stored).toHaveLength(1);
	});

	it('does not render again for saves that leave the poster unchanged', async () => {
		const { service, target, rendered, flush } = harness();
		service.request(target, project());
		await flush();
		service.request(target, project([clip(), clip({ id: 'later', from: 300 })]));
		await flush();
		expect(rendered).toHaveLength(1);
	});

	it('renders again when the first visible clip changes', async () => {
		const { service, target, rendered, flush } = harness();
		service.request(target, project());
		await flush();
		service.request(target, project([clip({ sourceStart: 60 })]));
		await flush();
		expect(rendered).toHaveLength(2);

		const resized = {
			...project([clip({ sourceStart: 60 })]),
			metadata: { width: 320, height: 180 }
		};
		service.request(target, resized);
		await flush();
		expect(rendered).toHaveLength(3);
		expect(rendered.at(-1)?.size).toEqual({ width: 320, height: 180 });
	});

	it('keeps the stored poster across sessions and rewrites it when the image is gone', async () => {
		const first = harness();
		first.service.request(first.target, project());
		await first.flush();
		const signature = first.signatures.get('local:p1') ?? '';

		const current = harness({ storedPoster: true });
		current.signatures.set('local:p1', signature);
		current.service.request(current.target, project());
		await current.flush();
		expect(current.rendered).toHaveLength(0);

		const missing = harness();
		missing.signatures.set('local:p1', signature);
		missing.service.request(missing.target, project());
		await missing.flush();
		expect(missing.rendered).toHaveLength(1);
	});

	it('waits for sources to load', async () => {
		const { service, target, rendered, flush } = harness({ mediaReady: () => false });
		service.request(target, project());
		await flush();
		expect(rendered).toHaveLength(0);
	});

	it('does not render while the editor is busy and renders on the next request', async () => {
		const { service, target, rendered, flush } = harness();
		let playing = true;
		service.request(target, project(), { busy: () => playing });
		await flush();
		expect(rendered).toHaveLength(0);
		playing = false;
		service.request(target, project(), { busy: () => playing });
		await flush();
		expect(rendered).toHaveLength(1);
	});

	it('does nothing for a project with nothing to show', () => {
		const { service, target, rendered, queue } = harness();
		service.request(target, project([clip({ type: 'audio' })]));
		expect(queue).toHaveLength(0);
		expect(rendered).toHaveLength(0);
	});
});
