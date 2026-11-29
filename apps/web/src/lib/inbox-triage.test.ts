import { describe, expect, it } from 'vitest';
import { orderTriageThread, triageCommand } from './inbox-triage';

function comment(id: string, minute: number, parent = '') {
	return {
		id,
		remote_id: `remote-${id}`,
		parent_remote_id: parent ? `remote-${parent}` : '',
		created_at: new Date(Date.UTC(2026, 7, 20, 10, minute)).toISOString()
	};
}

describe('orderTriageThread', () => {
	it('puts the newest question first and keeps each reply under its parent in conversation order', () => {
		const ordered = orderTriageThread([
			comment('old-spam', 0),
			comment('reply-late', 40, 'old-spam'),
			comment('fresh-question', 50),
			comment('reply-early', 10, 'old-spam')
		]);

		expect(ordered.map((item) => item.id)).toEqual([
			'fresh-question',
			'old-spam',
			'reply-early',
			'reply-late'
		]);
	});

	it('keeps replies whose parent is not loaded as top-level comments', () => {
		const ordered = orderTriageThread([comment('a', 1), comment('orphan', 5, 'missing')]);

		expect(ordered.map((item) => item.id)).toEqual(['orphan', 'a']);
	});
});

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

	it('maps j, k, r and e to triage commands', () => {
		expect([press('j'), press('k'), press('r'), press('e')]).toEqual([
			'next',
			'previous',
			'reply',
			'archive'
		]);
	});

	it('leaves typing, modified shortcuts and dialogs alone', () => {
		expect(press('j', {}, ['textarea'])).toBeNull();
		expect(press('e', {}, ['role="dialog"'])).toBeNull();
		expect(press('r', { metaKey: true })).toBeNull();
		expect(press('J', { shiftKey: true })).toBeNull();
		expect(press('x')).toBeNull();
	});
});
