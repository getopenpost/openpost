import { beforeEach, describe, expect, it, vi } from 'vitest';
import { postAgain, type PostAgainDependencies } from './reuse-post';

// SAFETY: postAgain forwards the fetched post to duplicatePublicationAsDraft without inspecting other fields.
const samplePost: Awaited<ReturnType<PostAgainDependencies['readPost']>> = {
	id: 'post-1',
	renditions: []
} as never;

function createdDraft(id: string) {
	// SAFETY: postAgain only reads draft.id from a created outcome to navigate to the new draft.
	return { status: 'created' as const, draft: { id } as never };
}

describe('reuse-post postAgain', () => {
	const readPost = vi.fn<PostAgainDependencies['readPost']>();
	const duplicatePublicationAsDraft = vi.fn<PostAgainDependencies['duplicatePublicationAsDraft']>();
	const goto = vi.fn<PostAgainDependencies['goto']>();
	const showToast = vi.fn<PostAgainDependencies['showToast']>();
	const deps: PostAgainDependencies = {
		readPost,
		duplicatePublicationAsDraft,
		goto,
		showToast,
		captureSession: () => () => true
	};

	beforeEach(() => {
		vi.clearAllMocks();
		readPost.mockResolvedValue(samplePost);
		duplicatePublicationAsDraft.mockResolvedValue(createdDraft('draft-1'));
		goto.mockResolvedValue(undefined);
	});

	it('reuses the same idempotency key for repeated postAgain calls on the same post', async () => {
		await postAgain('ws-1', 'reuse-same-post', deps);
		await postAgain('ws-1', 'reuse-same-post', deps);

		expect(duplicatePublicationAsDraft).toHaveBeenCalledTimes(2);
		const firstKey = duplicatePublicationAsDraft.mock.calls[0]?.[1]?.idempotencyKey;
		const secondKey = duplicatePublicationAsDraft.mock.calls[1]?.[1]?.idempotencyKey;
		expect(firstKey).toBeTruthy();
		expect(secondKey).toBe(firstKey);
	});

	it('bounds the in-memory idempotency cache at 100 entries by evicting the oldest post', async () => {
		const recorded = new Map<string, string>();
		duplicatePublicationAsDraft.mockImplementation(async (_post, options) => {
			return createdDraft(options.idempotencyKey);
		});

		for (let i = 0; i < 101; i += 1) {
			const id = `bounded-post-${i}`;
			await postAgain('ws-1', id, deps);
			const key = duplicatePublicationAsDraft.mock.calls.at(-1)?.[1]?.idempotencyKey ?? '';
			recorded.set(id, key);
		}

		// Entry 1 (the 2nd inserted) is still within the 100-entry window and keeps its key.
		await postAgain('ws-1', 'bounded-post-1', deps);
		expect(duplicatePublicationAsDraft.mock.calls.at(-1)?.[1]?.idempotencyKey).toBe(
			recorded.get('bounded-post-1')
		);

		// Entry 0 was evicted once 100 newer posts were cached, so it receives a fresh key.
		await postAgain('ws-1', 'bounded-post-0', deps);
		expect(duplicatePublicationAsDraft.mock.calls.at(-1)?.[1]?.idempotencyKey).not.toBe(
			recorded.get('bounded-post-0')
		);
	});
});
