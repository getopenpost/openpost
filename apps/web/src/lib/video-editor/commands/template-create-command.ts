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
	easing: z
		.enum(NAMED_EASINGS.map(({ id }) => id))
		.optional()
		.describe('Curve towards the next keyframe')
});
const base = {
	name: z.string().trim().min(1).max(120).describe('Unique; fields refer to it'),
	start: seconds.optional(),
	end: seconds.optional(),
	x: share.optional().describe('Centre, 0 left to 1 right; 0.5 when left out'),
	y: share.optional().describe('Centre, 0 top to 1 bottom; 0.5 when left out'),
	width: z.number().positive().max(10).optional().describe('Share of the block width'),
	height: z.number().positive().max(10).optional().describe('Share of the block height'),
	rotation: degrees.optional(),
	opacity: z.number().min(0).max(1).optional(),
	cornerRadius: z.number().min(0).max(10_000).optional(),
	keyframes: z.array(keyframe).max(200).optional()
};
const layer = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('text'),
		...base,
		text: z.string().min(1).max(5000),
		fontFamily: z.string().max(200).optional(),
		fontSize: z.number().positive().max(2).optional().describe('Share of the block height'),
		fontWeight: z.number().int().min(100).max(900).optional(),
		color: color.optional(),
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
		fill: color.nullable().optional().describe('null for an outline only'),
		stroke: color.optional(),
		strokeWidth: z.number().positive().max(1000).optional()
	}),
	z.object({ type: z.literal('image'), ...base, mediaId: z.string().min(1) })
]);

export const createTemplateCommand = defineEditorCommand({
	id: 'template.create',
	label: m.video_editor_command_template_create,
	scope: 'global',
	description:
		'Create a reusable animated template sequence from text, shape and image layers (back to front, normalized positions, seconds) with published fields and optional placed copies in one undo step. Returns compositionId, fields and itemIds; place more copies with template.place.',
	keywords: ['motion graphic', 'lower third', 'title card', 'composition', 'reusable', 'block'],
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
		layers: z.array(layer).min(1).max(60),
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
	run: (_ctx, { place = [], fields = [], width, height, ...args }) => {
		// A thrown failure rolls the whole step back.
		class Refused extends Error {
			constructor(readonly code: string) {
				super(code);
			}
		}
		const size = {
			width: width ?? sequenceStore.activeWidth,
			height: height ?? sequenceStore.activeHeight
		};
		let detail = '';
		const refuse = (code: string, message: string): never => {
			detail = message;
			throw new Refused(code);
		};
		try {
			return execute('CREATE_TEMPLATE', () => {
				const created = createTemplate({ ...args, ...size, fields });
				if (!created.ok)
					return refuse(
						'invalid-template',
						{
							'layer-names': 'two layers have the same name',
							field: `field ${created.detail} names no layer with that property`,
							media: `${created.detail} is not an image of this project`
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
