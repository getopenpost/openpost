import type { ScratchpadItem } from '@openpost/query-catalog';
import { expect, it } from 'vitest';
import { isInspiration, splitCapture } from './plan.ts';

const note = (extra: Partial<ScratchpadItem>): ScratchpadItem => ({
	id: 'note',
	planned_date: '',
	text: 'My comment on it',
	revision: 3,
	workspace_id: 'studio',
	created_at: '2026-03-20T12:00:00Z',
	updated_at: '2026-03-20T12:00:00Z',
	draft_text: '',
	source_url: '',
	source_author: '',
	source_excerpt: '',
	reference_ids: [],
	media_ids: [],
	voice_profile_id: '',
	...extra
});

it('treats someone else’s words as inspiration until the author writes their own', () => {
	const source_url = 'https://example.com/p/12';
	expect(isInspiration(note({ source_url }))).toBe(true);
	expect(isInspiration(note({ source_url, draft_text: 'My take' }))).toBe(false);
	expect(isInspiration(note({}))).toBe(false);
});

it('keeps a shared post link out of the author’s text', () => {
	expect(splitCapture('Try the opening\nhttps://example.com/p/12?q=2')).toEqual({
		text: 'Try the opening',
		source_url: 'https://example.com/p/12?q=2'
	});
	expect(splitCapture('https://')).toEqual({ text: 'https://' });
});
