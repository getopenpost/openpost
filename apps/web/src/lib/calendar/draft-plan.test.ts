import { describe, expect, it } from 'vitest';
import { canDropDraft, defaultDraftTime } from './draft-plan';

describe('defaultDraftTime', () => {
	it('uses 09:00 for an undated draft dropped on a future day', () => {
		expect(defaultDraftTime('2026-12-20', '2026-12-13', 14 * 60)).toBe('09:00');
	});

	it('keeps the draft planned time when it moves to another day', () => {
		expect(defaultDraftTime('2026-12-20', '2026-12-13', 14 * 60, '16:45')).toBe('16:45');
	});

	it('moves a time that already passed today to the next quarter hour', () => {
		expect(defaultDraftTime('2026-12-13', '2026-12-13', 14 * 60 + 7)).toBe('14:15');
		expect(defaultDraftTime('2026-12-13', '2026-12-13', 14 * 60, '09:00')).toBe('14:15');
	});

	it('keeps a later time today', () => {
		expect(defaultDraftTime('2026-12-13', '2026-12-13', 6 * 60)).toBe('09:00');
	});

	it('returns no time when today has no slot left', () => {
		expect(defaultDraftTime('2026-12-13', '2026-12-13', 23 * 60 + 50)).toBe('');
	});
});

describe('canDropDraft', () => {
	const draft = { workspaceId: 'w1' };

	it('accepts a draft from the open workspace when the Calendar shows it and the viewer can edit', () => {
		expect(canDropDraft(draft, 'w1', ['w1', 'w2'], true)).toBe(true);
	});

	it('rejects viewers who cannot edit', () => {
		expect(canDropDraft(draft, 'w1', ['w1'], false)).toBe(false);
	});

	it('rejects a draft from another workspace', () => {
		expect(canDropDraft(draft, 'w2', ['w1', 'w2'], true)).toBe(false);
	});

	it('rejects a draft whose workspace is filtered out of the Calendar', () => {
		expect(canDropDraft(draft, 'w1', ['w2'], true)).toBe(false);
	});

	it('rejects when nothing is being dragged', () => {
		expect(canDropDraft(null, 'w1', ['w1'], true)).toBe(false);
	});
});
