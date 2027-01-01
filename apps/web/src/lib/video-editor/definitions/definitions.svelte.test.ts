/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-chained-type-assertions, anti-slop/require-safety-comment-for-type-assertion -- Agent requests and answers are free JSON; every value read here is asserted. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import {
	ALL_FORMATS,
	BlobSource,
	BufferTarget,
	CanvasSource,
	Input,
	Mp4OutputFormat,
	Output,
	VideoSampleSink
} from 'mediabunny';
import { setWorkspaceRoot } from '@openpost/editor-shared/workspace';
import { handleVideoAgentRequest } from '#lib/editor-agent/video-executor.svelte.ts';
import { videoAgentRevision } from '#lib/editor-agent/video-revision.svelte.ts';
import { definitionCommands } from '../commands/definition-commands';
import { lookCommands } from '../commands/look-commands';
import { projectCommands } from '../commands/project-commands';
import { editorCommands } from '../commands/registry';
import { createTemplateCommand } from '../commands/template-create-command';
import { timelineCommands } from '../commands/timeline-commands';
import '../../../routes/layout.css';
import TransitionsGallery from '../components/transitions-gallery.svelte';
import { editorSession } from '../editor.svelte';
import { createExportableSequences } from '../export/exportable-sequences';
import { mediaPool } from '../media/pool.svelte';
import { renderVideoExport } from '../media/render-execution';
import { TimelineFrameRenderer } from '../media/render-export';
import { cloneProjectDocument } from '../project/project-clone';
import type { Project, TimelineItem } from '../project/types';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { transitionsStore } from '../timeline/actions/transitions-store.svelte';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { captureSnapshot } from '../timeline/commands/snapshot.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { snapshotTimelineState } from '../timeline/utils/state-snapshot.svelte';
import { BULLET, CIRCLE_LOGO, EFFECT_START, FILM_BURN } from './examples';
import { definitionFile, importDefinitionFile } from './file';
import { openDefinitions } from './open';
import { projectDefinitions, yourDefinitions } from './project';
import { definitionPainter } from './sheet';
import { readDefinition } from './schema';
import {
	admitDefinition,
	definitionFromDraft,
	mergeDefinitions,
	saveDefinition,
	type DefinitionDraft
} from './store.svelte';
import { svgOutlines } from './svg-shape';
import { TransitionShaderRunner } from './transition-shader';
import { definitionReference } from './types';
import { vetShader } from './vet';

const WIDTH = 160;
const HEIGHT = 90;
const RED = [230, 20, 20];
const BLUE = [20, 20, 230];

/** Sweeps from the left; the settings recolour what is behind the edge. */
const SWEEP = `uniform vec3 tint; // = vec3(1.0, 1.0, 1.0)
vec4 transition(vec2 uv) {
  return uv.x < progress ? vec4(getToColor(uv).rgb * tint, 1.0) : getFromColor(uv);
}`;

async function picture(id: string, [red, green, blue]: number[], width = WIDTH): Promise<void> {
	const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
	const context = canvas.getContext('2d')!;
	context.fillStyle = `rgb(${red} ${green} ${blue})`;
	context.fillRect(0, 0, width, HEIGHT);
	const blob = await canvas.convertToBlob({ type: 'image/png' });
	mediaPool.upsert(
		{
			id,
			storageType: 'cloud',
			remoteUrl: URL.createObjectURL(blob),
			fileName: `${id}.png`,
			fileSize: blob.size,
			mimeType: 'image/png',
			duration: 0,
			width: WIDTH,
			height: HEIGHT,
			fps: 0,
			codec: 'png',
			bitrate: 0,
			tags: ['image']
		},
		'ready'
	);
}

/** White on the left for the first half of a second, white on the right after it. */
async function matteVideo(id: string): Promise<void> {
	const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
	const context = canvas.getContext('2d')!;
	const target = new BufferTarget();
	const output = new Output({ format: new Mp4OutputFormat(), target });
	const source = new CanvasSource(canvas, { codec: 'avc', bitrate: 1_000_000 });
	output.addVideoTrack(source, { frameRate: 30 });
	await output.start();
	for (let frame = 0; frame < 30; frame++) {
		context.fillStyle = 'black';
		context.fillRect(0, 0, WIDTH, HEIGHT);
		context.fillStyle = 'white';
		context.fillRect(frame < 15 ? 0 : WIDTH / 2, 0, WIDTH / 2, HEIGHT);
		await source.add(frame / 30, 1 / 30);
	}
	await output.finalize();
	const blob = new Blob([target.buffer!], { type: 'video/mp4' });
	mediaPool.upsert(
		{
			...mediaPool.get('a')!,
			id,
			remoteUrl: URL.createObjectURL(blob),
			fileName: `${id}.mp4`,
			fileSize: blob.size,
			mimeType: 'video/mp4',
			duration: 1,
			fps: 30,
			codec: 'avc',
			tags: ['video']
		},
		'ready'
	);
}

function clip(id: string, from: number): TimelineItem {
	return {
		id,
		trackId: 'v',
		type: 'image',
		mediaId: id,
		label: id,
		from,
		durationInFrames: 30,
		sourceWidth: WIDTH,
		sourceHeight: HEIGHT
	};
}

function pixel(source: CanvasImageSource, x: number, y: number): number[] {
	const context = new OffscreenCanvas(WIDTH, HEIGHT).getContext('2d')!;
	context.drawImage(source, 0, 0);
	return [...context.getImageData(x, y, 1, 1).data].slice(0, 3);
}

function pixels(source: CanvasImageSource): Uint8ClampedArray {
	const context = new OffscreenCanvas(WIDTH, HEIGHT).getContext('2d')!;
	context.drawImage(source, 0, 0);
	return context.getImageData(0, 0, WIDTH, HEIGHT).data;
}

function near(actual: number[], expected: number[], room = 4): void {
	expect(
		Math.max(...actual.map((value, at) => Math.abs(value - expected[at]!))),
		`${actual} instead of ${expected}`
	).toBeLessThanOrEqual(room);
}

function current(): Project {
	return createExportableSequences(
		snapshotTimelineState(editorSession.project!),
		captureSnapshot(),
		null
	)[0]!.project;
}

/** Draws one frame the way an export does. */
async function exportedFrame(frame: number, project = current()): Promise<OffscreenCanvas> {
	const renderer = new TimelineFrameRenderer(project, { width: WIDTH, height: HEIGHT });
	return renderer.render(frame);
}

interface AgentResult {
	status: string;
	image_base64?: string;
	error?: string;
	results: Record<string, unknown>[];
}

async function agent(
	kind: string,
	value: Record<string, unknown>,
	target_id?: string
): Promise<AgentResult> {
	const result = await handleVideoAgentRequest({
		id: crypto.randomUUID(),
		operation: 'video_edit',
		status: 'running',
		arguments: {
			project_id: 'project',
			expected_revision: await videoAgentRevision(),
			actions: [target_id ? { kind, target_id, value } : { kind, args: value }]
		}
	});
	return result as unknown as AgentResult;
}

let unregister: () => void;

beforeEach(async () => {
	setWorkspaceRoot(await navigator.storage.getDirectory());
	unregister = editorCommands.register([
		...timelineCommands,
		...projectCommands,
		...lookCommands,
		...definitionCommands,
		createTemplateCommand
	]);
	commandHistory.clearHistory();
	transitionsStore.setAll([]);
	timelineStore.__resetForTesting();
	await Promise.all([picture('a', RED), picture('b', BLUE)]);
	const track = {
		id: 'v',
		name: 'V1',
		kind: 'video' as const,
		height: 60,
		order: 0,
		visible: true,
		locked: false,
		muted: false,
		solo: false
	};
	const items = [clip('a', 0), clip('b', 30)];
	editorSession.project = {
		id: 'project',
		name: 'Project',
		description: '',
		createdAt: 0,
		updatedAt: 0,
		duration: 2,
		metadata: { width: WIDTH, height: HEIGHT, fps: 30, backgroundColor: '#000000' },
		timeline: { tracks: [track], items }
	};
	editorSession.loading = false;
	sequenceStore.load(editorSession.project.timeline!, editorSession.project.metadata);
	timelineStore.setAll({ tracks: [track], items, currentFrame: 0, fps: 30 });
});

afterEach(() => {
	unregister();
	for (const { remoteUrl } of mediaPool.mediaList) if (remoteUrl) URL.revokeObjectURL(remoteUrl);
	mediaPool.clear();
	setWorkspaceRoot(null);
	editorSession.project = null;
});

async function shownBy(draft: DefinitionDraft): Promise<string> {
	const result = await admitDefinition(definitionFromDraft(draft));
	if (!result.ok) throw new Error(JSON.stringify(result.problems));
	return result.reference;
}

describe('transitions and effects made by hand', () => {
	it.each([
		['circle logo', { ...CIRCLE_LOGO, name: 'Circle' }],
		['bullet', { ...BULLET, name: 'Bullet' }],
		['film burn', { ...FILM_BURN, name: 'Burn' }]
	] as [string, DefinitionDraft][])(
		'%s starts on the first clip, ends on the second and mixes them between',
		async (_name, draft) => {
			const size = { width: WIDTH, height: HEIGHT };
			const flat = ([red, green, blue]: number[]) => {
				const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
				const context = canvas.getContext('2d')!;
				context.fillStyle = `rgb(${red} ${green} ${blue})`;
				context.fillRect(0, 0, WIDTH, HEIGHT);
				return canvas;
			};
			const painter = await definitionPainter(await shownBy(draft), size, {
				a: flat(RED),
				b: flat(BLUE)
			});
			for (const [x, y] of [
				[2, 2],
				[80, 45],
				[157, 87]
			] as const) {
				near(pixel(painter.paint(0), x, y), RED);
				near(pixel(painter.paint(1), x, y), BLUE);
			}
			const middle = pixels(painter.paint(0.5));
			const count = (wanted: number[]) => {
				let found = 0;
				for (let at = 0; at < middle.length; at += 4)
					if (wanted.every((value, channel) => Math.abs(middle[at + channel]! - value) < 40))
						found += 1;
				return found;
			};
			expect(count(RED)).toBeGreaterThan(200);
			expect(count(BLUE)).toBeGreaterThan(200);
			painter.dispose();
		}
	);

	it('takes the shape from a picture or a video of the project', async () => {
		await Promise.all([picture('logo', [255, 255, 255], WIDTH / 2), matteVideo('matte')]);
		const still = [0, 1].map((at) => ({ at, x: 0.5, y: 0.5, scale: 1, rotation: 0 }));
		const show = async (mediaId: string) => {
			const defined = await agent('transition.define', {
				name: mediaId,
				shape: { mediaId },
				keyframes: still
			});
			expect(defined.status, JSON.stringify(defined)).toBe('committed');
			const { reference } = defined.results[0] as Record<string, string>;
			await agent('transition.apply', { itemIds: ['a'], presentation: reference });
			return transitionsStore.list[0]!;
		};

		// The left half of the logo is opaque, so the second clip shows there.
		await show('logo');
		const logo = await exportedFrame(30);
		near(pixel(logo, 40, 45), BLUE);
		near(pixel(logo, 120, 45), RED);

		// The video plays over the transition: left first, then right.
		const { durationInFrames } = await show('matte');
		const quarter = Math.round(durationInFrames / 4);
		const early = await exportedFrame(30 - quarter);
		near(pixel(early, 40, 45), BLUE, 12);
		near(pixel(early, 120, 45), RED, 12);
		const late = await exportedFrame(30 + quarter);
		near(pixel(late, 40, 45), RED, 12);
		near(pixel(late, 120, 45), BLUE, 12);
	}, 60_000);

	it('keeps the outlines of a filled drawing and refuses one drawn as lines', () => {
		const drawing = (attributes: string, inner = '') =>
			svgOutlines(
				`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" ${attributes}>${inner}<path d="M4 4H20V20Z"/></svg>`
			);
		expect(drawing('fill="#123456"')).toEqual({
			type: 'path',
			viewBox: [0, 0, 24, 24],
			paths: ['M4 4H20V20Z']
		});
		expect(drawing('fill="none" stroke="currentColor" stroke-width="2"')).toBeNull();
		expect(drawing('style="fill: none; stroke: #000"')).toBeNull();
		expect(drawing('', '<style>path{fill:none;stroke:#000}</style>')).toBeNull();
	});

	it('shows an effect draft after a transition draft used the same preview', async () => {
		const drafts: DefinitionDraft[] = [
			{ ...FILM_BURN, name: 'Draft' },
			{
				...EFFECT_START,
				name: 'Draft',
				source: 'vec4 effect(vec2 uv) { return vec4(1.0 - getColor(uv).rgb, 1.0); }'
			}
		];
		for (const draft of drafts)
			expect(await admitDefinition(definitionFromDraft(draft, 'draft'))).toMatchObject({
				ok: true
			});
		const red = new OffscreenCanvas(WIDTH, HEIGHT);
		const context = red.getContext('2d')!;
		context.fillStyle = 'rgb(230 20 20)';
		context.fillRect(0, 0, WIDTH, HEIGHT);
		const painter = await definitionPainter(
			'custom-draft-v1',
			{ width: WIDTH, height: HEIGHT },
			{ a: red, b: red }
		);
		near(pixel(painter.paint(0.5), 80, 45), [25, 235, 235]);
		painter.dispose();
	});

	it('names the line of a mistake and does not save', async () => {
		const result = await saveDefinition({
			kind: 'shader-transition',
			name: 'Broken',
			parameters: [],
			source:
				'uniform float size; // = 0.5\nvec4 transition(vec2 uv) {\n  float edge = missing;\n  return getToColor(uv) * edge * size;\n}'
		});
		expect(result).toMatchObject({ ok: false, problems: [{ line: 3 }] });
		expect(projectDefinitions()).toEqual([]);
	});

	it('lets an agent define, test, apply and export a gl-transitions shader', async () => {
		const failed = await agent('definition.test', {
			transition: { source: 'vec4 transition(vec2 uv) {\n  return vec3(1.0);\n}' }
		});
		expect(failed.results[0]).toMatchObject({ valid: false, problems: [{ line: 2 }] });

		const defined = await agent('transition.define', { name: 'Sweep', source: SWEEP });
		const { reference, definitionId } = defined.results[0] as Record<string, string>;
		const tested = await agent('definition.test', { definitionId });
		expect(tested.results[0]).toMatchObject({ valid: true, problems: [] });
		expect(tested.image_base64!.length).toBeGreaterThan(1000);

		const applied = await agent('transition.apply', {
			itemIds: ['a'],
			presentation: reference,
			properties: { tint: [0, 1, 0.5] }
		});
		expect(applied.status, JSON.stringify(applied)).toBe('committed');
		expect(transitionsStore.list).toHaveLength(1);

		// Frame 30 is halfway: green-blue tint on the left, the first clip on the right.
		const frame = await exportedFrame(30);
		near(pixel(frame, 20, 45), [0, 20, 115]);
		near(pixel(frame, 140, 45), RED);

		const { blob } = await renderVideoExport(current(), { format: 'mp4', codec: 'avc' });
		const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
		const sample = await new VideoSampleSink((await input.getPrimaryVideoTrack())!).getSample(
			30 / 30
		);
		const file = new OffscreenCanvas(WIDTH, HEIGHT);
		sample!.draw(file.getContext('2d')!, 0, 0);
		sample!.close();
		input.dispose();
		near(pixel(file, 20, 45), [0, 20, 115], 14);
		near(pixel(file, 140, 45), RED, 14);
	}, 60_000);

	it('draws the preview and the export alike, pixel by pixel', async () => {
		const reference = await shownBy({ ...FILM_BURN, name: 'Burn' });
		const saved = await saveDefinition({ ...FILM_BURN, name: 'Burn' });
		if (!saved.ok) throw new Error('not saved');
		expect(reference).not.toBe(saved.reference);
		await agent('transition.apply', {
			itemIds: ['a'],
			presentation: saved.reference
		});
		const [{ url: a }, { url: b }] = ['a', 'b'].map((id) => ({
			url: mediaPool.get(id)!.remoteUrl!
		})) as [{ url: string }, { url: string }];
		const load = async (url: string) => createImageBitmap(await (await fetch(url)).blob());
		const painter = await definitionPainter(
			reference,
			{ width: WIDTH, height: HEIGHT },
			{ a: await load(a), b: await load(b) }
		);
		const preview = pixels(painter.paint(0.5));
		const exported = pixels(await exportedFrame(30));
		let worst = 0;
		for (let at = 0; at < preview.length; at++)
			worst = Math.max(worst, Math.abs(preview[at]! - exported[at]!));
		expect(worst).toBeLessThanOrEqual(2);
	});

	it('exports a plain cut when a transition is missing', async () => {
		transitionsStore.setAll([
			{
				id: 't',
				fromItemId: 'a',
				toItemId: 'b',
				type: 'crossfade',
				presentation: 'custom-gone-v1',
				durationInFrames: 20,
				alignment: 0.5
			} as never
		]);
		near(pixel(await exportedFrame(25), 80, 45), RED);
		near(pixel(await exportedFrame(35), 80, 45), BLUE);
	});

	it('runs an effect with its settings, and keeps clips on their version until updated', async () => {
		const tint = (colour: string) =>
			`uniform float amount; // = 1.0\nvec4 effect(vec2 uv) {\n  return mix(getColor(uv), vec4(${colour}, 1.0), amount);\n}`;
		const first = await agent('effect.define', { name: 'Tint', source: tint('0.0, 1.0, 0.0') });
		const { reference, definitionId } = first.results[0] as Record<string, string>;
		const added = await agent('effect.add', { kind: reference }, 'a');
		expect(added.status, JSON.stringify(added)).toBe('committed');
		near(pixel(await exportedFrame(5), 80, 45), [0, 255, 0]);

		await agent('definition.update', { definitionId, source: tint('1.0, 1.0, 1.0') });
		near(pixel(await exportedFrame(5), 80, 45), [0, 255, 0]);
		const updated = await agent('definition.update', {
			definitionId,
			source: tint('1.0, 1.0, 0.0'),
			updateClips: true
		});
		expect(updated.results[0]).toMatchObject({ version: 3, updatedClips: 1 });
		near(pixel(await exportedFrame(5), 80, 45), [255, 255, 0]);

		await agent('definition.remove', { definitionId });
		expect(yourDefinitions()).toEqual([]);
		near(pixel(await exportedFrame(5), 80, 45), [255, 255, 0]);
	});

	it('travels with a saved, copied and shared project', async () => {
		const saved = await saveDefinition({ ...BULLET, name: 'Bullet' });
		const code = await saveDefinition({ ...EFFECT_START, name: 'Split' });
		if (!saved.ok || !code.ok) throw new Error(JSON.stringify([saved, code]));
		await agent('transition.apply', { itemIds: ['a'], presentation: saved.reference });
		const document = snapshotTimelineState(editorSession.project!);
		const reopened = openDefinitions(JSON.parse(JSON.stringify(document)) as Project);
		expect(reopened.map(definitionReference).toSorted()).toEqual(
			[saved.reference, code.reference].toSorted()
		);
		// An export carries only what its clips use.
		expect(current().definitions?.map(definitionReference)).toEqual([saved.reference]);
		expect(cloneProjectDocument(current()).definitions).toEqual(current().definitions);

		const file = definitionFile(code.definition);
		editorSession.setDefinitions([]);
		const imported = await importDefinitionFile(file);
		expect(imported).toMatchObject({ ok: true });
		expect(yourDefinitions().map(({ name }) => name)).toEqual(['Split']);

		// The same name and version with other content must not replace what is here.
		const other = { ...code.definition, name: 'Other' };
		const merged = await mergeDefinitions([other]);
		if (!merged.ok) throw new Error('not merged');
		expect(merged.references.get(code.reference)).not.toBe(code.reference);
		expect(
			yourDefinitions()
				.map(({ name }) => name)
				.toSorted()
		).toEqual(['Other', 'Split']);
	});

	it('makes an animated block with fields in one call and one undo step', async () => {
		const made = await agent('template.create', {
			name: 'Card',
			durationSeconds: 1,
			layers: [
				{ type: 'shape', name: 'Back', shape: 'rectangle', fill: '#00ff00', width: 1, height: 1 },
				{
					type: 'image',
					name: 'Photo',
					mediaId: 'a',
					width: 0.5,
					height: 0.5,
					keyframes: [
						{ at: 0, x: 0.25 },
						{ at: 0.5, x: 0.75 }
					]
				}
			],
			fields: [
				{ name: 'Background', layer: 'Back', property: 'fill' },
				{ name: 'Photo', layer: 'Photo', property: 'image' }
			],
			place: [{ frame: 60 }, { frame: 90, fields: { Background: '#ffffff', Photo: 'b' } }]
		});
		expect(made.status, JSON.stringify(made)).toBe('committed');
		expect(made.results[0]!.itemIds).toHaveLength(2);
		const start = await exportedFrame(60);
		near(pixel(start, 40, 45), RED);
		near(pixel(start, 120, 45), [0, 255, 0]);
		const later = await exportedFrame(80);
		near(pixel(later, 120, 45), RED);
		const filled = await exportedFrame(90);
		near(pixel(filled, 40, 45), BLUE);
		near(pixel(filled, 120, 45), [255, 255, 255]);

		commandHistory.undo();
		expect(timelineStore.items).toHaveLength(2);
		expect(sequenceStore.compositions).toHaveLength(0);
	});

	it('never cuts off words that need more height than their box', async () => {
		await agent('template.create', {
			name: 'Title',
			durationSeconds: 1,
			layers: [
				{ type: 'shape', name: 'Back', shape: 'rectangle', fill: '#000000', width: 1, height: 1 },
				{ type: 'text', name: 'Words', text: 'I\nI\nI', fontSize: 0.2, height: 0.1 }
			],
			place: [{ frame: 60 }]
		});
		const frame = await exportedFrame(60);
		const lit = (top: number, bottom: number) =>
			Array.from({ length: bottom - top }, (_, row) => pixel(frame, 80, top + row)).some(
				([red]) => red! > 128
			);
		expect([lit(12, 30), lit(36, 54), lit(60, 78)]).toEqual([true, true, true]);
	});

	it('creates a transition in the gallery, applies it, deletes it and brings it back', async () => {
		const onapply = vi.fn();
		await page.viewport(480, 800);
		const gallery = render(TransitionsGallery, { onapply });
		await userEvent.click(page.getByRole('button', { name: 'Create' }));
		await userEvent.fill(page.getByRole('textbox', { name: 'Name' }), 'Logo wipe');
		await userEvent.click(page.getByRole('button', { name: 'Save' }));
		const card = page.getByRole('button', { name: /^Logo wipe/ }).first();
		await userEvent.click(card);
		const [saved] = yourDefinitions();
		expect(saved).toMatchObject({ name: 'Logo wipe', kind: 'shape-transition', version: 1 });
		await vi.waitFor(() =>
			expect(onapply).toHaveBeenCalledWith(definitionReference(saved!), undefined)
		);

		await userEvent.click(page.getByRole('button', { name: 'More actions for Logo wipe' }));
		await userEvent.click(page.getByRole('menuitem', { name: 'Delete' }));
		expect(yourDefinitions()).toEqual([]);
		await gallery.unmount();
	});

	it('refuses a shader that is slow at one moment and tolerates a single slow try', () => {
		const slowAtOneMoment = readDefinition({
			id: 'slow-moment',
			version: 1,
			name: 'Slow moment',
			createdAt: 1,
			kind: 'shader-transition',
			parameters: [],
			source:
				'vec4 transition(vec2 uv) { return mix(getFromColor(uv), getToColor(uv), clamp(progress, 0.0, 1.0)); }'
		});
		const busyBlip = readDefinition({
			id: 'busy-blip',
			version: 1,
			name: 'Busy blip',
			createdAt: 1,
			kind: 'shader-transition',
			parameters: [],
			source:
				'vec4 transition(vec2 uv) { return mix(getFromColor(uv), getToColor(uv), progress * 0.99); }'
		});
		if (
			!slowAtOneMoment.ok ||
			slowAtOneMoment.definition.kind !== 'shader-transition' ||
			!busyBlip.ok ||
			busyBlip.definition.kind !== 'shader-transition'
		)
			throw new Error('expected valid definitions');

		const originalDraw = TransitionShaderRunner.prototype.draw;
		let now = 0;
		const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
		const drawSpy = vi.spyOn(TransitionShaderRunner.prototype, 'draw').mockImplementation(function (
			this: TransitionShaderRunner,
			...args
		) {
			originalDraw.apply(this, args);
			now += (args[5].op_progress ?? 0) > 0.6 ? 120 : 5;
		});
		try {
			expect(vetShader(slowAtOneMoment.definition).ok).toBe(false);
		} finally {
			drawSpy.mockRestore();
			perfSpy.mockRestore();
		}

		now = 0;
		let slowDraws = 0;
		const perfSpy2 = vi.spyOn(performance, 'now').mockImplementation(() => now);
		const drawSpy2 = vi
			.spyOn(TransitionShaderRunner.prototype, 'draw')
			.mockImplementation(function (this: TransitionShaderRunner, ...args) {
				originalDraw.apply(this, args);
				// Warmup + first timed try at 0.5 are slow; retries are fast.
				now += (args[5].op_progress ?? 0) === 0.5 && slowDraws++ < 2 ? 120 : 5;
			});
		try {
			expect(vetShader(busyBlip.definition).ok).toBe(true);
		} finally {
			drawSpy2.mockRestore();
			perfSpy2.mockRestore();
		}
	});

	it('refuses an unchecked shader carried by a library recipe and accepts a valid one', async () => {
		const { showDefinitions } = await import('../library/definitions');
		const { definitionIsReady } = await import('./runtime');
		const bad = {
			id: 'unchecked-lib-while',
			version: 1,
			name: 'Unchecked',
			createdAt: 1,
			kind: 'shader-effect' as const,
			parameters: [],
			source: 'vec4 effect(vec2 uv) { while (uv.x < -1.0) { uv.x += 1.0; } return getColor(uv); }'
		};
		const good = {
			id: 'checked-lib-invert',
			version: 1,
			name: 'Invert',
			createdAt: 1,
			kind: 'shader-effect' as const,
			parameters: [],
			source: 'vec4 effect(vec2 uv) { return vec4(1.0 - getColor(uv).rgb, 1.0); }'
		};
		await showDefinitions([
			{
				kind: 'effects',
				effects: [
					{ kind: 'gpu', effectId: definitionReference(bad), params: {} },
					{ kind: 'gpu', effectId: definitionReference(good), params: {} }
				],
				definitions: [bad, good]
			}
		]);
		expect(definitionIsReady(definitionReference(bad))).toBe(false);
		expect(definitionIsReady(definitionReference(good))).toBe(true);
	});

	it('keeps refused definitions in the project and gallery without running them', async () => {
		const { definitionIsReady } = await import('./runtime');
		const { definitionStatus } = await import('./status.svelte');
		const refused = {
			id: 'kept-refused',
			version: 1,
			name: 'Broken wipe',
			createdAt: 1,
			kind: 'shader-transition' as const,
			parameters: [],
			source: 'vec4 transition(vec2 uv) { while (uv.x < -1.0) {} return getToColor(uv); }'
		};
		const valid = {
			id: 'kept-valid',
			version: 1,
			name: 'Clean wipe',
			createdAt: 2,
			kind: 'shader-transition' as const,
			parameters: [],
			source: 'vec4 transition(vec2 uv) { return mix(getFromColor(uv), getToColor(uv), progress); }'
		};
		const reopened = openDefinitions({
			...editorSession.project!,
			definitions: [refused, valid]
		});
		// Every saved definition stays in the project so the next save cannot drop it.
		expect(reopened).toEqual([refused, valid]);
		expect(definitionIsReady(definitionReference(refused))).toBe(false);
		expect(definitionStatus.problemsOf(definitionReference(refused))?.length).toBeGreaterThan(0);

		editorSession.setDefinitions(reopened);
		const onapply = vi.fn();
		await page.viewport(480, 800);
		const gallery = render(TransitionsGallery, { onapply });
		const card = page.getByRole('button', { name: 'Broken wipe', exact: true });
		await expect.element(card).toHaveAttribute('aria-disabled', 'true');
		await userEvent.click(page.getByRole('button', { name: 'More actions for Broken wipe' }));
		await expect.element(page.getByRole('menuitem', { name: 'Edit' })).toBeVisible();
		await userEvent.click(page.getByRole('menuitem', { name: 'Delete' }));
		expect(yourDefinitions().map(({ name }) => name)).toEqual(['Clean wipe']);
		await gallery.unmount();
	});

	it('clears an earlier project registration when a new project opens with a refused or empty one', async () => {
		const { definitionIsReady } = await import('./runtime');
		const first = {
			id: 'same-family',
			version: 1,
			name: 'Green tint',
			createdAt: 1,
			kind: 'shader-effect' as const,
			parameters: [],
			source: 'vec4 effect(vec2 uv) { return vec4(0.0, 1.0, 0.0, 1.0); }'
		};
		const secondRefused = {
			...first,
			name: 'Bad tint',
			source: 'vec4 effect(vec2 uv) { while (uv.x < -1.0) {} return vec4(1.0, 0.0, 0.0, 1.0); }'
		};
		const admitted = await admitDefinition(first);
		expect(admitted.ok).toBe(true);
		expect(definitionIsReady(definitionReference(first))).toBe(true);

		openDefinitions({ ...editorSession.project!, definitions: [secondRefused] });
		expect(definitionIsReady(definitionReference(secondRefused))).toBe(false);
	});

	it('checks each library recipe independently so large earlier items do not drop later ones', async () => {
		const { showDefinitions } = await import('../library/definitions');
		const { definitionIsReady } = await import('./runtime');
		const largeImage = `data:image/png;base64,${'A'.repeat(1_300_000)}`;
		const heavyRecipes = Array.from({ length: 5 }, (_, index) => ({
			kind: 'transition' as const,
			presentation: `custom-heavy-lib-${index}-v1`,
			definitions: [
				{
					id: `heavy-lib-${index}`,
					version: 1,
					name: `Heavy ${index}`,
					createdAt: index + 1,
					kind: 'shape-transition' as const,
					shape: {
						type: 'image' as const,
						channel: 'alpha' as const,
						image: { data: largeImage, width: 10, height: 10 }
					},
					reveal: 'inside' as const,
					fit: 'contain' as const,
					softness: 0,
					keyframes: [{ at: 0, x: 0.5, y: 0.5, scale: 1, rotation: 0 }]
				}
			]
		}));
		const later = {
			id: 'later-library-effect',
			version: 1,
			name: 'Later effect',
			createdAt: 10,
			kind: 'shader-effect' as const,
			parameters: [],
			source: 'vec4 effect(vec2 uv) { return vec4(getColor(uv).bgr, 1.0); }'
		};
		await showDefinitions([
			...heavyRecipes,
			{
				kind: 'effects',
				effects: [{ kind: 'gpu', effectId: definitionReference(later), params: {} }],
				definitions: [later]
			}
		]);
		expect(definitionIsReady(definitionReference(later))).toBe(true);
	});

	it('skips re-timing definitions the page already vetted when registering in a busy worker', async () => {
		const { clearRegisteredDefinitions, definitionIsReady, prepareDefinitions, vettedDefinitions } =
			await import('./runtime');
		const { readDefinitions } = await import('./schema');
		const effectDef = {
			id: 'worker-vetted-effect',
			version: 1,
			name: 'Page vetted',
			createdAt: 1,
			kind: 'shader-effect' as const,
			parameters: [],
			source: 'vec4 effect(vec2 uv) { return vec4(getColor(uv).gbr, 1.0); }'
		};
		const admitted = await admitDefinition(effectDef);
		expect(admitted.ok).toBe(true);
		const vetted = vettedDefinitions([effectDef]);
		expect(vetted).toEqual([definitionReference(effectDef)]);

		// Simulate a fresh worker under heavy CPU load where timing would exceed 60ms.
		clearRegisteredDefinitions();
		const originalDraw = TransitionShaderRunner.prototype.draw;
		let now = 0;
		const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => now);
		const drawSpy = vi.spyOn(TransitionShaderRunner.prototype, 'draw').mockImplementation(function (
			this: TransitionShaderRunner,
			...args
		) {
			originalDraw.apply(this, args);
			now += 120;
		});
		try {
			await prepareDefinitions(readDefinitions([structuredClone(effectDef)]), {
				skipTiming: new Set(vetted)
			});
			expect(definitionIsReady(definitionReference(effectDef))).toBe(true);
			// The worker never ran vetShader timing draws for a page-vetted definition.
			expect(drawSpy).not.toHaveBeenCalled();
		} finally {
			drawSpy.mockRestore();
			perfSpy.mockRestore();
		}
	});
});
