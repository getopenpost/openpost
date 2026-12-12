import { beforeEach, describe, expect, it, vi } from 'vitest';

import { commentReference, postReference, createReferenceSaver } from './save-reference.ts';
const saveNote = vi.fn();
const comment = {
	kind: 'comment',
	body: '  Would love a follow-up on pricing  ',
	hidden: false,
	provider_post_url: 'https://social.example/p/1'
};

describe('source capture', () => {
	beforeEach(() => saveNote.mockReset());

	it('keeps only the public words and link of a visible comment', () => {
		expect(commentReference('studio', comment)).toEqual({
			workspace_id: 'studio',
			text: '',
			source_excerpt: 'Would love a follow-up on pricing',
			source_url: 'https://social.example/p/1'
		});
		expect(commentReference('studio', { ...comment, kind: undefined })?.source_excerpt).toBe(
			'Would love a follow-up on pricing'
		);
	});

	it('refuses anything that is not a visible public comment', () => {
		for (const item of [
			{ ...comment, kind: 'review' },
			{ ...comment, kind: 'mention' },
			{ ...comment, kind: 'message' },
			{ ...comment, hidden: true },
			{ ...comment, deleted_at: '2026-12-01T00:00:00Z' },
			{ ...comment, body: '   ' }
		])
			expect(commentReference('studio', item)).toBeNull();
		expect(commentReference('', comment)).toBeNull();
	});

	it('drops links the Scratchpad would reject', () => {
		expect(
			commentReference('studio', { ...comment, provider_post_url: 'https://me:pw@x.example/' })
				?.source_url
		).toBe('');
		expect(postReference('studio', { title: '', excerpt: '', external_url: 'javascript:1' })).toBe(
			null
		);
	});

	it('uses a post title and excerpt without repeating the title', () => {
		expect(
			postReference('studio', {
				title: 'Launch day',
				excerpt: 'Launch day is here',
				external_url: 'https://social.example/p/2'
			})
		).toMatchObject({
			source_excerpt: 'Launch day is here',
			source_url: 'https://social.example/p/2'
		});
		expect(postReference('studio', { title: 'Notes', excerpt: 'Body' })?.source_excerpt).toBe(
			'Notes\n\nBody'
		);
	});

	it('limits excerpts by Unicode character after including the title', () => {
		const saved = postReference('studio', { title: 'T', excerpt: '🍋'.repeat(50000) });
		expect(Array.from(saved!.source_excerpt!).length).toBe(50000);
		expect(saved!.source_excerpt!.endsWith('🍋')).toBe(true);
	});
	it('saves again when a previously saved reference was deleted', async () => {
		saveNote.mockResolvedValueOnce({ id: 'removed' }).mockResolvedValueOnce({ id: 'new' });
		const save = createReferenceSaver(saveNote, async () => false);
		const body = commentReference('studio', comment)!;
		await save('comment:1', body);
		expect(await save('comment:1', body)).toEqual({ id: 'new' });
	});
	it('saves a source once across double clicks and repeat clicks', async () => {
		let finish!: (value: { id: string }) => void;
		saveNote.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
		const saveReference = createReferenceSaver(saveNote, async () => true);
		const body = commentReference('studio', comment)!;
		const first = saveReference('comment:1', body);
		const second = saveReference('comment:1', body);
		finish({ id: 'n1' });
		expect(await first).toEqual({ id: 'n1' });
		expect(await second).toEqual({ id: 'n1' });
		expect(await saveReference('comment:1', body)).toEqual({ id: 'n1' });
		expect(saveNote).toHaveBeenCalledTimes(1);
	});

	it('lets a failed save be retried', async () => {
		saveNote.mockRejectedValueOnce(new Error('nope')).mockResolvedValueOnce({ id: 'n2' });
		const saveReference = createReferenceSaver(saveNote, async () => true);
		const body = commentReference('studio', comment)!;
		await expect(saveReference('comment:2', body)).rejects.toThrow('nope');
		expect(await saveReference('comment:2', body)).toEqual({ id: 'n2' });
		expect(saveNote).toHaveBeenCalledTimes(2);
	});
});
