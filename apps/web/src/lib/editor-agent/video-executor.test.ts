import { beforeEach, expect, it } from 'vitest';
import { editorSession } from '$lib/video-editor/editor.svelte';
import type { Project, TimelineItem, TimelineTrack } from '$lib/video-editor/project/types';
import { resolvePreExpressionItemAt } from '$lib/video-editor/timeline/animated-properties';
import { transitionsStore } from '$lib/video-editor/timeline/actions/transitions.svelte';
import { commandHistory } from '$lib/video-editor/timeline/commands/command-store.svelte';
import { timelineStore } from '$lib/video-editor/timeline/stores/timeline-store.svelte';
import { buildTextStylePresetTemplate } from '$lib/video-editor/typography/text-style-presets';
import { getTextItemSpans } from '$lib/video-editor/typography/text-item-spans';
import { handleVideoAgentRequest, videoAgentRevision } from './video-executor.svelte';

const track: TimelineTrack = {
	id: 'text',
	name: 'Text',
	kind: 'video',
	height: 60,
	order: 0,
	visible: true,
	locked: false,
	muted: false,
	solo: false
};

function textItem(extra: Partial<TimelineItem>): TimelineItem {
	return {
		id: 'title',
		trackId: track.id,
		type: 'text',
		label: 'Title',
		text: 'Title',
		from: 0,
		durationInFrames: 60,
		transform: { x: 0, y: 0, width: 800, height: 200, rotation: 0, opacity: 1 },
		...extra
	};
}

function load(items: TimelineItem[]): void {
	timelineStore.setAll({ tracks: [track], items, currentFrame: 0, fps: 30 });
}

interface EditAction {
	kind: string;
	target_id: string;
	value: {
		text?: string;
		x?: number;
		font_size?: number;
		frame?: number;
		kind?: string;
		effect_id?: string;
		params?: Record<string, number | string | boolean>;
		enabled?: boolean;
	};
}

async function edit(actions: EditAction[]): ReturnType<typeof handleVideoAgentRequest> {
	return handleVideoAgentRequest({
		id: crypto.randomUUID(),
		operation: 'video_edit',
		status: 'running',
		arguments: {
			project_id: 'project',
			expected_revision: await videoAgentRevision(),
			actions
		}
	});
}

function current(id = 'title'): TimelineItem {
	return timelineStore.itemById.get(id)!;
}

beforeEach(() => {
	commandHistory.clearHistory();
	transitionsStore.setAll([]);
	timelineStore.__resetForTesting();
	editorSession.project = {
		id: 'project',
		name: 'Project',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: 2,
		metadata: {
			width: 1920,
			height: 1080,
			fps: 30,
			backgroundColor: '#000000'
		},
		timeline: { tracks: [track], items: [] }
	} satisfies Project;
	editorSession.loading = false;
});

it('text.set replaces the copy a styled two-line preset renders', async () => {
	const preset = buildTextStylePresetTemplate('lower-third', {
		width: 1920,
		height: 1080
	});
	load([textItem({ ...preset })]);
	const styles = current().textSpans!.map(({ text: _text, ...style }) => style);
	expect(getTextItemSpans(current()).map((span) => span.text)).toEqual([
		'Name',
		'Role or subtitle'
	]);

	const result = await edit([
		{
			kind: 'text.set',
			target_id: 'title',
			value: { text: 'Rodrigo Dias\nEngineer' }
		}
	]);

	expect(result.status).toBe('committed');
	expect(getTextItemSpans(current()).map((span) => span.text)).toEqual([
		'Rodrigo Dias',
		'Engineer'
	]);
	expect(current().textSpans!.map(({ text: _text, ...style }) => style)).toEqual(styles);
	expect(current().label).toBe('Rodrigo Dias');
});

it('item.transform keys a keyframed position instead of a hidden static value', async () => {
	load([
		textItem({
			keyframes: { x: { frames: [0, 30], values: [100, 500] } }
		})
	]);

	await edit([
		{
			kind: 'item.transform',
			target_id: 'title',
			value: { x: 900, frame: 15 }
		}
	]);

	expect(resolvePreExpressionItemAt(current(), 15).transform?.x).toBe(900);
	expect(resolvePreExpressionItemAt(current(), 0).transform?.x).toBe(100);
});

it('text.style keys a keyframed font size at the requested frame', async () => {
	load([
		textItem({
			fontSize: 40,
			keyframes: { fontSize: { frames: [0, 30], values: [40, 80] } }
		})
	]);

	await edit([
		{
			kind: 'text.style',
			target_id: 'title',
			value: { font_size: 120, frame: 30 }
		}
	]);

	expect(resolvePreExpressionItemAt(current(), 30).fontSize).toBe(120);
	expect(resolvePreExpressionItemAt(current(), 0).fontSize).toBe(40);
});

it('effect.add and effect.set author GPU effects with params validated by the registry', async () => {
	load([textItem({})]);

	const added = await edit([
		{
			kind: 'effect.add',
			target_id: 'title',
			value: { kind: 'gpu-gaussian-blur', params: { radius: 24 } }
		}
	]);
	expect(added.status).toBe('committed');
	const [blur] = current().effects!;
	expect(blur).toMatchObject({
		type: 'gpu',
		effectId: 'gpu-gaussian-blur',
		enabled: true
	});
	expect(blur!.params.radius).toBe(24);

	const updated = await edit([
		{
			kind: 'effect.set',
			target_id: 'title',
			value: { effect_id: blur!.id, params: { radius: 8 }, enabled: false }
		}
	]);
	expect(updated.status).toBe('committed');
	expect(current().effects![0]).toMatchObject({ id: blur!.id, enabled: false });
	expect(current().effects![0]!.params.radius).toBe(8);

	// gpu-gaussian-blur radius is declared 0..50 and has no param named strength.
	const invalidParams: Record<string, number>[] = [{ radius: 51 }, { strength: 1 }];
	for (const params of invalidParams) {
		await expect(
			edit([
				{
					kind: 'effect.set',
					target_id: 'title',
					value: { effect_id: blur!.id, params }
				}
			])
		).rejects.toThrow();
	}
	expect(current().effects![0]!.params.radius).toBe(8);
});

it('effect.add maps the retired CSS names to their GPU effects', async () => {
	load([textItem({})]);

	await edit([
		{ kind: 'effect.add', target_id: 'title', value: { kind: 'hue-rotate' } },
		{ kind: 'effect.add', target_id: 'title', value: { kind: 'blur' } }
	]);

	// The old defaults were 45 degrees (a 0.125 turn) and a 4px blur (radius = 3 * sigma).
	const [hue, blur] = current().effects!;
	expect(hue).toMatchObject({
		effectId: 'gpu-hue-shift',
		params: { shift: 0.125 }
	});
	expect(blur).toMatchObject({
		effectId: 'gpu-gaussian-blur',
		params: { radius: 12 }
	});
});
