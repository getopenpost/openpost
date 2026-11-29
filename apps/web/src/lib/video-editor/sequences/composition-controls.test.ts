import { expect, it } from 'vitest';
import { COMPOSITION_CONTROLS_VERSION, type TimelineItem } from '../project/types';
import {
	applyCompositionControlOverrides,
	compositionControlUnavailableReason,
	getCompositionControlCandidates,
	sanitizeCompositionControlSchema
} from './composition-controls';

const lowerThird: TimelineItem = {
	id: 'lower-third',
	type: 'text',
	trackId: 'track-video-main',
	label: 'Lower Third',
	from: 0,
	durationInFrames: 90,
	color: '#f9fafb',
	textSpans: [
		{ text: 'Name', fontWeight: 700 },
		{ text: 'Role or subtitle', color: '#cbd5e1' }
	]
};

it('publishes each line of a two-line text template as its own field', () => {
	const text = getCompositionControlCandidates([lowerThird]).filter(
		(candidate) => candidate.property === 'text.text'
	);
	expect(text.map((candidate) => [candidate.spanIndex, candidate.defaultValue])).toEqual([
		[0, 'Name'],
		[1, 'Role or subtitle']
	]);
	expect(compositionControlUnavailableReason(lowerThird)).toBeNull();
});

it('fills one line of a placed template and leaves the other line as authored', () => {
	const schema = sanitizeCompositionControlSchema(
		{
			version: COMPOSITION_CONTROLS_VERSION,
			controls: [
				{
					id: 'role',
					name: 'Role',
					targetItemId: 'lower-third',
					property: 'text.text',
					kind: 'text',
					spanIndex: 1
				},
				{
					id: 'role-color',
					name: 'Role color',
					targetItemId: 'lower-third',
					property: 'text.color',
					kind: 'color',
					spanIndex: 1
				}
			]
		},
		[lowerThird]
	);
	expect(schema?.controls.map((control) => control.defaultValue)).toEqual([
		'Role or subtitle',
		'#cbd5e1'
	]);
	const [resolved] = applyCompositionControlOverrides([lowerThird], schema, {
		role: 'Head of Product',
		'role-color': '#facc15'
	});
	expect(resolved?.textSpans).toEqual([
		{ text: 'Name', fontWeight: 700 },
		{ text: 'Head of Product', color: '#facc15' }
	]);
});

it('says why a layer has nothing to publish', () => {
	const gradient: TimelineItem = {
		id: 'card',
		type: 'shape',
		trackId: 'track-video-main',
		label: 'Card',
		from: 0,
		durationInFrames: 30,
		fillType: 'linear'
	};
	expect(compositionControlUnavailableReason(gradient)).toBe('gradient');
	expect(
		compositionControlUnavailableReason({ ...gradient, id: 'clip', type: 'video', label: 'Clip' })
	).toBe('layer-type');
});
