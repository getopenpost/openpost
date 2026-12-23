import { describe, expect, it } from 'vitest';
import { triageCommand } from './inbox-triage';

describe('triageCommand', () => {
	function press(key: string, init: Partial<KeyboardEvent> = {}, inside: string[] = []) {
		return triageCommand(
			{
				key,
				defaultPrevented: false,
				isComposing: false,
				metaKey: false,
				ctrlKey: false,
				altKey: false,
				shiftKey: false,
				...init
			},
			(selector) => inside.some((match) => selector.includes(match))
		);
	}

	it('moves, replies, finishes and undoes from single keys', () => {
		expect(['j', 'k', 'r', 'e', 'f', 'h', 'u', 'Escape'].map((key) => press(key))).toEqual([
			'next',
			'previous',
			'reply',
			'done',
			'follow-up',
			'history',
			'undo',
			'back'
		]);
		expect(press('?', { shiftKey: true })).toBe('help');
	});

	it('leaves the arrows to a conversation that scrolls', () => {
		expect(press('ArrowDown')).toBe('next');
		expect(press('ArrowDown', {}, ['data-inbox-conversation'])).toBeNull();
		expect(press('ArrowDown', {}, ['data-inbox-history'])).toBeNull();
		expect(press('j', {}, ['data-inbox-conversation'])).toBe('next');
	});

	it('leaves typing, modified shortcuts and dialogs alone', () => {
		expect(press('j', {}, ['textarea'])).toBeNull();
		expect(press('e', {}, ['role="dialog"'])).toBeNull();
		expect(press('r', { metaKey: true })).toBeNull();
		expect(press('J', { shiftKey: true })).toBeNull();
		expect(press('x')).toBeNull();
	});
});
