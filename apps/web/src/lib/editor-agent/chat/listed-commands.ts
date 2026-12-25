/*
 * The commands a request most often needs, listed for the model so a simple
 * edit takes one answer. The rest are found by search.
 */
import type { ArgumentSchema } from '../argument-schema';
import { createSignatures } from './signature';

export interface ChatCommand {
	id: string;
	about: string;
	exclusive?: boolean;
	args: ArgumentSchema;
}

export type ChatSelectionKind = 'text' | 'picture' | 'shape' | 'video' | 'audio';

const LISTED = {
	video: [
		'clip.split',
		'clip.trim',
		'clip.move',
		'clip.delete',
		'clip.rippleDelete',
		'range.extract',
		'clip.speed',
		'clip.fades',
		'item.transform',
		'item.crop',
		'transition.apply',
		'motion.applyPreset',
		'color.adjust',
		'color.look',
		'audio.gain',
		'audio.ducking',
		'audio.enhanceVoice',
		'speech.removeFillers',
		'speech.shortenPauses',
		'speech.removeWords',
		'captions.enable',
		'captions.style',
		'project.canvas'
	],
	image: [
		'design.compose',
		'design.fill',
		'design.copies',
		'text.add',
		'text.set',
		'text.style',
		'image.add',
		'image.replace',
		'image.fit',
		'background.remove',
		'shape.add',
		'gradient.add',
		'layer.transform',
		'layer.align',
		'layer.order',
		'layer.set',
		'layer.duplicate',
		'layer.delete',
		'grade.set',
		'brand.apply',
		'page.background',
		'page.duplicate',
		'page.delete',
		'page.resize'
	]
} as const;

const FOR_SELECTION = {
	video: {
		video: ['clip.speedRamp', 'clips.reframe', 'clip.duplicate'],
		picture: ['clips.reframe', 'clip.duplicate'],
		audio: ['audio.eq', 'audio.noiseReduction', 'audio.trimToPicture'],
		text: ['clip.duplicate', 'keyframes.add']
	},
	image: {
		text: ['text.emphasis', 'text.fit', 'layer.effects'],
		picture: ['image.crop', 'layer.mask', 'layer.effects'],
		shape: ['shape.style', 'layer.effects']
	}
} satisfies Record<'video' | 'image', Partial<Record<ChatSelectionKind, string[]>>>;

/** Original video actions take `target_id` and `value`; the executor checks them itself. */
const VIDEO_ACTIONS = `Written as {kind, target_id?, value} instead:
text.add: value {text: string, frame: int, track_id?: string}
text.set: target_id, value {text: string}
text.style: target_id, value {font_size?: number, color?: string, font_family?: string, align?: "left"|"center"|"right"}
media.insert: Place project media. value {media_id: string, frame: int, track_id?: string}`;

/** Every command named above, by editor. */
export const CHOSEN_COMMANDS = {
	video: [...LISTED.video, ...Object.values(FOR_SELECTION.video).flat()],
	image: [...LISTED.image, ...Object.values(FOR_SELECTION.image).flat()]
};

function lines(commands: readonly ChatCommand[], ids: readonly string[]): string {
	const byID = new Map(commands.map((command) => [command.id, command]));
	const signatures = createSignatures();
	const listed = ids.flatMap((id) => {
		const command = byID.get(id);
		if (!command) return [];
		const about = command.about.replace(/\s*Example args?:.*$/s, '').trim();
		return [
			`${id}${command.exclusive ? ' (alone)' : ''}: ${about} ${signatures.line(command.args)}`
		];
	});
	const shared = signatures.shared();
	return [...listed, ...(shared ? [shared] : [])].join('\n');
}

/** The same for every request, so providers can keep it cached. */
export function listedCommands(kind: 'video' | 'image', commands: readonly ChatCommand[]): string {
	const listed = lines(commands, LISTED[kind]);
	return kind === 'video' ? `${listed}\n${VIDEO_ACTIONS}` : listed;
}

export function commandsForSelection(
	kind: 'video' | 'image',
	selection: ChatSelectionKind | undefined,
	commands: readonly ChatCommand[]
): string {
	const chosen: Partial<Record<ChatSelectionKind, string[]>> = FOR_SELECTION[kind];
	return lines(commands, (selection && chosen[selection]) ?? []);
}
