/* Makes an animated block with fields in one call: layers, keyframes, fields and copies. */
import { z } from 'zod';
import { m } from '#lib/paraglide/messages.js';
import { updateItemProperties } from '../timeline/actions/items';
import { NAMED_EASINGS } from '../timeline/easing';
import { createTemplate } from '../sequences/create-template';
import { nestSequence } from '../sequences/sequence-actions';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { execute } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { controlOverrides } from './project-commands';
import { commandFailure, defineEditorCommand } from './types';

const share = z.number().min(-5).max(6);
const color = z.string().regex(/^#[0-9a-f]{6}$/i, 'expected a #rrggbb color');
const seconds = z.number().min(0).max(600);
const degrees = z.number().min(-7200).max(7200);

const keyframe = z.object({
	at: seconds.describe('Seconds from the start of the block'),
	x: share.optional(),
	y: share.optional(),
	scale: z.number().min(0).max(100).optional(),
	rotation: degrees.optional(),
	opacity: z.number().min(0).max(1).optional(),
	drawn: z
		.number()
		.min(0)
		.max(1)
		.optional()
		.describe('How much of a line or outline is drawn; 0 to 1 draws it on'),
	easing: z
		.enum(NAMED_EASINGS.map(({ id }) => id))
		.optional()
		.describe('Curve towards the next keyframe')
});
const timed = {
	name: z.string().trim().min(1).max(120).describe('Unique; fields and lines refer to it'),
	start: seconds.optional(),
	end: seconds.optional(),
	rotation: degrees.optional(),
	opacity: z.number().min(0).max(1).optional(),
	keyframes: z.array(keyframe).max(200).optional()
};
const base = {
	...timed,
	x: share.optional().describe('Centre, 0 left to 1 right; 0.5 when left out'),
	y: share.optional().describe('Centre, 0 top to 1 bottom; 0.5 when left out'),
	width: z.number().positive().max(10).optional().describe('Share of the block width'),
	height: z.number().positive().max(10).optional().describe('Share of the block height'),
	cornerRadius: z.number().min(0).max(10_000).optional().describe('Pixels')
};
const words = {
	fontFamily: z.string().max(200).optional(),
	fontSize: z.number().positive().max(2).optional().describe('Share of the block height'),
	fontWeight: z.number().int().min(100).max(900).optional(),
	color: color.optional().describe('Of the text')
};
const point = z.tuple([share, share]);
const lineEnd = z.union([z.string().min(1), point]);
const layer = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('text'),
		...base,
		text: z.string().min(1).max(5000),
		...words,
		align: z.enum(['left', 'center', 'right']).optional()
	}),
	z.object({
		type: z.literal('shape'),
		...base,
		shape: z.enum([
			'rectangle',
			'circle',
			'ellipse',
			'triangle',
			'star',
			'polygon',
			'heart',
			'arrow'
		]),
		text: z.string().min(1).max(5000).optional().describe('Written in its middle, moves with it'),
		...words,
		fill: color.nullable().optional().describe('null for an outline only'),
		stroke: color.optional(),
		strokeWidth: z.number().positive().max(1000).optional().describe('Pixels')
	}),
	z.object({
		type: z.literal('line'),
		...timed,
		from: lineEnd.describe('Name of a layer, meeting its edge, or [x, y]'),
		to: lineEnd,
		via: z.array(point).max(50).optional().describe('Points it passes'),
		curved: z.boolean().optional().describe('Curve smoothly through via'),
		bend: z
			.number()
			.min(-1)
			.max(1)
			.optional()
			.describe('Bow out by this share of its length; above 0 is up when it runs right'),
		arrow: z.enum(['start', 'end', 'both']).optional(),
		stroke: color.optional(),
		strokeWidth: z.number().positive().max(1000).optional().describe('Pixels')
	}),
	z.object({ type: z.literal('image'), ...base, mediaId: z.string().min(1) })
]);

export const createTemplateCommand = defineEditorCommand({
	id: 'template.create',
	label: m.video_editor_command_template_create,
	scope: 'global',
	description:
		'Create an animated diagram, title or other reusable block from text, shape, line and image layers (back to front, positions as shares of the block, times in seconds), with optional fields and placed copies, in one undo step. Lines connect layers by name and draw on with drawn keyframes; replaces rebuilds a block and its placed copies. Returns compositionId, fields and itemIds; place more copies with template.place.',
	keywords: [
		'motion graphic',
		'diagram',
		'animation',
		'arrow',
		'flowchart',
		'lower third',
		'title card',
		'composition',
		'reusable',
		'block'
	],
	args: z.object({
		name: z.string().trim().min(1).max(120),
		durationSeconds: z.number().min(0.1).max(600),
		width: z
			.number()
			.int()
			.min(16)
			.max(8192)
			.optional()
			.describe('The open sequence when left out'),
		height: z.number().int().min(16).max(8192).optional(),
		replaces: z
			.string()
			.min(1)
			.optional()
			.describe('compositionId of a block to rebuild with this content'),
		layers: z.array(layer).min(1).max(100),
		fields: z
			.array(
				z.object({
					name: z.string().trim().min(1).max(120),
					layer: base.name,
					property: z.enum(['text', 'color', 'fill', 'stroke', 'image'])
				})
			)
			.max(100)
			.optional(),
		place: z
			.array(
				z.object({
					frame: z.number().int().nonnegative(),
					trackId: z.string().min(1).optional(),
					fields: z.record(z.string(), z.string().max(2000)).optional()
				})
			)
			.max(200)
			.optional()
	}),
	run: (_ctx, { place = [], fields = [], width, height, replaces, ...args }) => {
		// A thrown failure rolls the whole step back.
		class Refused extends Error {
			constructor(readonly code: string) {
				super(code);
			}
		}
		const before = replaces ? sequenceStore.compositionById.get(replaces) : undefined;
		if (replaces && (!before || replaces === sequenceStore.activeSequenceId))
			return commandFailure(
				'missing-template',
				before ? 'open another sequence before rebuilding this one' : `no block ${replaces}`
			);
		const size = {
			width: width ?? before?.width ?? sequenceStore.activeWidth,
			height: height ?? before?.height ?? sequenceStore.activeHeight
		};
		let detail = '';
		const refuse = (code: string, message: string): never => {
			detail = message;
			throw new Refused(code);
		};
		try {
			return execute('CREATE_TEMPLATE', () => {
				const created = createTemplate({ ...args, ...size, fields }, before);
				if (!created.ok)
					return refuse(
						'invalid-template',
						{
							'layer-names': 'two layers have the same name',
							field: `field ${created.detail} names no layer with that property`,
							media: `${created.detail} is not an image of this project`,
							line: `${created.detail} is not a text, shape or image layer`
						}[created.reason]
					);
				const { compositionId } = created;
				const itemIds = place.map((copy) => {
					const resolved = controlOverrides(compositionId, copy.fields ?? {}, undefined);
					if ('error' in resolved) return refuse('invalid-field', resolved.error);
					const [visual] = nestSequence(compositionId, copy.frame, copy.trackId);
					if (Object.keys(resolved.overrides).length > 0)
						updateItemProperties(visual!, {
							compositionControlOverrides: resolved.overrides
						});
					return visual!;
				});
				return {
					ok: true as const,
					changed: true,
					compositionId,
					fields: created.fields,
					itemIds,
					durationInFrames: Math.max(1, Math.round(args.durationSeconds * timelineStore.fps))
				};
			});
		} catch (error) {
			if (error instanceof Refused) return commandFailure(error.code, detail);
			throw error;
		}
	}
});
