import { describe, expect, it } from 'vitest';
import type {
	MediaGenerationMode,
	MediaGenerationModel,
	MediaGenerationOption,
	MediaGenerationRun
} from '@openpost/query-catalog';
import {
	acceptedKinds,
	buildRequest,
	fieldLabel,
	formatMicrousd,
	imageMode,
	inputLimits,
	isComplete,
	keepFiles,
	keepValues,
	modeFields,
	parseChoice,
	runValues,
	usableModels
} from './form';

const write: MediaGenerationMode = {
	id: 'write',
	label: 'From text',
	inputs: [],
	options: [
		{ name: 'duration', type: 'integer', min: 2, max: 9, default: 4 },
		{ name: 'audio', type: 'boolean', default: true },
		{ name: 'steps', type: 'integer', values: [10, 20] },
		{ name: 'curve', type: 'matrix' }
	]
};
const mix: MediaGenerationMode = {
	id: 'mix',
	label: 'From pictures',
	inputs: [
		{ name: 'pictures', type: 'image', list: true, required: true, max: 3 },
		{ name: 'guide', type: 'video', list: false, required: false, max_seconds: 8 }
	],
	options: [{ name: 'duration', type: 'integer', min: 2, max: 5 }]
};
const future: MediaGenerationMode = {
	id: 'future',
	label: 'From a scan',
	inputs: [{ name: 'scan', type: 'mesh', list: false, required: true }],
	options: []
};
const model: MediaGenerationModel = {
	id: 'sample',
	name: 'Sample',
	type: 'video',
	modes: [write, mix, future]
};

describe('generation form', () => {
	it('shows only what it can fill in', () => {
		expect(usableModels([model], 'video')[0]?.modes.map((mode) => mode.id)).toEqual([
			'write',
			'mix'
		]);
		expect(usableModels([model], 'image')).toEqual([]);
		const fields = modeFields(write);
		expect(fields.main.map((option) => option.name)).toEqual(['duration', 'audio']);
		expect(fields.more.map((option) => option.name)).toEqual(['steps']);
		expect(acceptedKinds(['image/png', 'audio/*'])).toEqual(['image', 'audio']);
	});

	it('sends changes and leaves the defaults to the provider', () => {
		expect(
			buildRequest('ws', 'sample', write, ' Rain ', {}, { duration: 4, audio: false, steps: 20 })
		).toEqual({
			workspace_id: 'ws',
			model: 'sample',
			mode: 'write',
			prompt: 'Rain',
			options: { audio: false, steps: 20 }
		});
		expect(
			buildRequest('ws', 'sample', mix, '', { pictures: ['a', 'b'], guide: ['c', 'd'] }, {})
		).toEqual({
			workspace_id: 'ws',
			model: 'sample',
			mode: 'mix',
			prompt: '',
			inputs: { pictures: ['a', 'b'], guide: ['c'] }
		});
	});

	it('waits for required files, or for words when there are none', () => {
		expect(isComplete(write, '  ', {}, {})).toBe(false);
		expect(isComplete(write, 'Rain', {}, {})).toBe(true);
		expect(isComplete(mix, 'Rain', {}, {})).toBe(false);
		expect(isComplete(mix, '', { pictures: ['a'] }, {})).toBe(true);
		const needs = (option: Partial<MediaGenerationOption>) => ({
			...write,
			options: [{ name: 'loop', type: 'boolean', required: true, ...option }]
		});
		expect(isComplete(needs({}), 'Rain', {}, {})).toBe(false);
		expect(isComplete(needs({ default: false }), 'Rain', {}, {})).toBe(true);
	});

	it('carries over what the next mode also takes', () => {
		expect(keepValues(mix, { duration: 4, audio: false })).toEqual({ duration: 4 });
		expect(keepValues(mix, { duration: 9 })).toEqual({});
		expect(keepValues(write, { steps: 15 })).toEqual({});
		expect(keepValues(mix, { duration: 'abc' })).toEqual({});
		expect(keepValues(mix, { duration: 2.5 })).toEqual({});
		expect(keepValues(write, { audio: 'false' })).toEqual({});
		expect(keepFiles(mix, { pictures: ['a'], other: ['b'] })).toEqual({ pictures: ['a'] });
		expect(keepFiles(mix, { pictures: ['a', 'b', 'c', 'd'], guide: ['e', 'f'] })).toEqual({
			pictures: ['a', 'b', 'c'],
			guide: ['e']
		});
	});

	it('keeps the type of a choice', () => {
		const steps = write.options[2]!;
		expect(parseChoice(steps, '20')).toBe(20);
		expect(parseChoice(steps, '30')).toBeUndefined();
	});

	it('reads a finished run back into the form', () => {
		const run: MediaGenerationRun = {
			id: 'run',
			workspace_id: 'ws',
			model: 'sample',
			model_name: 'Sample',
			mode: 'mix',
			type: 'video',
			prompt: '',
			inputs: { pictures: ['a'] },
			options: { duration: 3, nested: { a: 1 } },
			state: 'completed',
			error_message: '',
			result_media_ids: [],
			cost_microusd: null,
			created_at: '',
			updated_at: ''
		};
		expect(runValues(run)).toEqual({ files: { pictures: ['a'] }, values: { duration: 3 } });
	});

	it('names fields it does not know', () => {
		expect(fieldLabel('grain_level')).toBe('Grain level');
		expect(fieldLabel('audio')).not.toBe(fieldLabel('audio', 'audio'));
		expect(inputLimits(mix.inputs[0]!)).toContain('3');
		expect(inputLimits(mix.inputs[1]!)).toBe('≤ 8 s');
	});

	it('finds the Image Editor modes by what they need', () => {
		expect(imageMode(model, 'generate')?.id).toBe('write');
		expect(imageMode(model, 'edit')?.id).toBe('mix');
	});

	it('writes prices people can read', () => {
		expect(formatMicrousd(300_000, 'en')).toBe('$0.30');
		expect(formatMicrousd(982_000, 'en')).toBe('$0.98');
		expect(formatMicrousd(14_400, 'en')).toBe('$0.014');
	});
});
