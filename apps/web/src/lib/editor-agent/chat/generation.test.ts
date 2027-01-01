import { afterEach, expect, it, vi } from 'vitest';
import { abortError } from '#lib/errors.ts';
import * as generations from '#lib/query/media-generation.ts';
import { createChatGenerator } from './generation';

const priced = {
	request: { workspace_id: 'ws', model: 'sample', mode: 'write', prompt: 'Rain' },
	costMicrousd: 150_000,
	question: '',
	detail: ''
};
afterEach(() => void vi.restoreAllMocks());

it('asks again with the same key when an answer is lost, but never for another account', async () => {
	const create = vi.spyOn(generations, 'createMediaGeneration');
	let account = 'one';
	const generator = createChatGenerator('ws', () => account);

	create.mockRejectedValue(new TypeError('Failed to fetch'));
	await expect(generator.start(priced, 'key')).rejects.toThrow('look in Media');
	expect(create.mock.calls.map(([, actor, key]) => [actor, key])).toEqual([
		['one', 'key'],
		['one', 'key']
	]);

	create.mockClear();
	create.mockRejectedValue(abortError());
	await expect(generator.start(priced, 'key')).rejects.toThrow();
	expect(create).toHaveBeenCalledTimes(1);

	create.mockClear();
	create.mockImplementation(async () => {
		account = 'two';
		throw new TypeError('Failed to fetch');
	});
	await expect(generator.start(priced, 'key')).rejects.toThrow('Failed to fetch');
	expect(create).toHaveBeenCalledTimes(1);
});
