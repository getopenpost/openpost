import { parseDate } from '@internationalized/date';
import { describe, expect, it } from 'vitest';
import { canDropDraft, defaultDraftTime, draftScheduleAt, shortDraftTitle } from './draft-plan';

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

describe('shortDraftTitle', () => {
	it.each([
		['Glaze test', 'Glaze test'],
		['Gift cards are back. Any amount, sent by email.', 'Gift cards are back. Any amount…'],
		['Start with the rent.\n\nThe rest is clay.', 'Start with the rent.'],
		['粘土'.repeat(20), `${'粘土'.repeat(16)}…`],
		['👩‍🎨'.repeat(40), `${'👩‍🎨'.repeat(32)}…`]
	])('shortens %s', (title, short) => {
		expect(shortDraftTitle(title)).toBe(short);
	});
});

describe('draftScheduleAt', () => {
	const now = Date.parse('2026-03-20T12:00:00Z');

	it('reports a future time skipped by daylight saving as nonexistent, not past', () => {
		expect(draftScheduleAt(parseDate('2026-03-29'), '01:30', 'Europe/Lisbon', now)).toEqual({
			error: 'nonexistent'
		});
		expect(draftScheduleAt(parseDate('2026-03-08'), '02:30', 'America/New_York', now)).toEqual({
			error: 'nonexistent'
		});
	});

	it('reports an existing time that already passed as past', () => {
		expect(draftScheduleAt(parseDate('2026-03-20'), '11:00', 'Europe/Lisbon', now)).toEqual({
			error: 'past'
		});
	});

	it('reports past when no time is left today', () => {
		expect(draftScheduleAt(parseDate('2026-03-20'), '', 'Europe/Lisbon', now)).toEqual({
			error: 'past'
		});
	});

	it('returns the instant for a valid future time', () => {
		expect(draftScheduleAt(parseDate('2026-03-29'), '10:30', 'Europe/Lisbon', now)).toEqual({
			scheduledAt: '2026-03-29T09:30:00.000Z'
		});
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
