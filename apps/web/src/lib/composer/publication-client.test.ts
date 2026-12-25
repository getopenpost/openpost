import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openPostQueryKeys, schedulingQueryKeys } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import { queryClient } from '#lib/query/client.ts';
import { registerQueryAuthorizationBoundary } from '#lib/query/authorization-boundary.ts';
import { createComposerPublicationClient } from './publication-client';
import { toUserMessage } from '#lib/errors.ts';
import { ComposerClientError } from './session';

type Publication = components['schemas']['PublicationResponse'];

const mocks = { post: vi.fn(), put: vi.fn() };

beforeEach(() => {
	queryClient.clear();
	mocks.post.mockReset();
	mocks.put.mockReset();
	vi.spyOn(client, 'POST').mockImplementation(mocks.post);
	vi.spyOn(client, 'PUT').mockImplementation(mocks.put);
});

afterEach(() => {
	registerQueryAuthorizationBoundary(undefined);
	vi.restoreAllMocks();
});

describe('composer publication query cache', () => {
	it('cancels an older list before reconciling a successful mutation', async () => {
		const stale = publicationFixture();
		const current = { ...stale, revision: 2, title: 'Current title' };
		const listKey = schedulingQueryKeys.publications('workspace-1', {
			status: 'draft'
		});
		let resolveList!: (value: Publication[]) => void;
		let listSignal: AbortSignal | undefined;
		const listResponse = new Promise<Publication[]>((resolve) => {
			resolveList = resolve;
		});
		const pendingList = queryClient
			.fetchQuery({
				queryKey: listKey,
				queryFn: ({ signal }) => {
					listSignal = signal;
					return listResponse;
				}
			})
			.catch(() => undefined);
		await vi.waitFor(() => expect(listSignal).toBeInstanceOf(AbortSignal));
		mocks.post.mockResolvedValue({
			data: current,
			response: new Response(null, { status: 201 })
		});

		await createComposerPublicationClient('workspace-1').create(
			'workspace-1',
			{
				title: 'Current title',
				content_profile: '',
				source_text: 'We shipped it.'
			},
			'first-save'
		);
		resolveList([stale]);
		await pendingList;

		expect(listSignal?.aborted).toBe(true);
		expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true);
		expect(
			queryClient.getQueryData(openPostQueryKeys.publications.detail('workspace-1', current.id))
		).toEqual(current);
	});

	it('does not seed an old actor publication after their cache was cleared', async () => {
		const oldIdentity = { userID: 'user-old', epoch: 1 };
		let activeIdentity = oldIdentity;
		registerQueryAuthorizationBoundary({
			captureIdentity: () => activeIdentity,
			isIdentityCurrent: (identity) => identity === activeIdentity,
			settleUnauthorized: vi.fn()
		});
		let resolveCreate!: (value: { data: Publication; response: Response }) => void;
		mocks.post.mockImplementation(
			() =>
				new Promise((resolve) => {
					resolveCreate = resolve;
				})
		);
		const request = createComposerPublicationClient('workspace-1').create(
			'workspace-1',
			{
				title: 'Old actor draft',
				content_profile: '',
				source_text: 'Do not restore me.'
			},
			'first-save'
		);
		await vi.waitFor(() => expect(mocks.post).toHaveBeenCalledOnce());

		activeIdentity = { userID: 'user-new', epoch: 2 };
		queryClient.clear();
		const newActorKey = openPostQueryKeys.publications.detail('workspace-2', 'publication-new');
		queryClient.setQueryData(newActorKey, {
			...publicationFixture(),
			id: 'publication-new',
			workspace_id: 'workspace-2'
		});
		resolveCreate({
			data: publicationFixture(),
			response: new Response(null, { status: 201 })
		});
		await request;

		expect(
			queryClient.getQueryData(
				openPostQueryKeys.publications.detail('workspace-1', 'publication-1')
			)
		).toBeUndefined();
		expect(queryClient.getQueryData(newActorKey)).toBeDefined();
	});

	it('turns a raw API failure into a translated reason instead of the server text', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		mocks.post.mockResolvedValue({
			error: { title: 'Not Found', status: 404, detail: 'publication not found' },
			response: new Response(null, { status: 404 })
		});

		const failure = await createComposerPublicationClient('workspace-1')
			.schedule('publication-1', 3)
			.catch((cause: unknown) => cause);

		expect(failure).toBeInstanceOf(ComposerClientError);
		expect(toUserMessage(failure, 'The post could not be scheduled.')).toBe(
			'The post could not be scheduled. The file or item no longer exists.'
		);
	});

	it('keeps the server explanation for a validation failure', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const issues = [{ code: 'media_required', severity: 'error', social_account_id: 'youtube-1' }];
		mocks.post.mockResolvedValue({
			error: { status: 400, detail: 'Add a video for YouTube.', issues },
			response: new Response(null, { status: 400 })
		});

		const failure = await createComposerPublicationClient('workspace-1')
			.schedule('publication-1', 3)
			.catch((cause: unknown) => cause);

		expect(toUserMessage(failure, 'The post could not be scheduled.')).toBe(
			'The post could not be scheduled. Add a video for YouTube.'
		);
		expect(failure).toMatchObject({ issues });
	});

	it('rejects a created publication returned for another Workspace', async () => {
		mocks.post.mockResolvedValue({
			data: { ...publicationFixture(), workspace_id: 'workspace-2' },
			response: new Response(null, { status: 201 })
		});

		await expect(
			createComposerPublicationClient('workspace-1').create(
				'workspace-1',
				{
					title: 'Wrong Workspace',
					content_profile: '',
					source_text: 'Wrong response.'
				},
				'first-save'
			)
		).rejects.toEqual(
			expect.objectContaining<Partial<ComposerClientError>>({
				category: 'not_found'
			})
		);
		expect(
			queryClient.getQueryData(
				openPostQueryKeys.publications.detail('workspace-1', 'publication-1')
			)
		).toBeUndefined();
	});

	it('updates cached unfiltered draft lists in place on autosave without invalidating them', async () => {
		const sidebarKey = schedulingQueryKeys.publications('workspace-1', {
			status: 'draft',
			limit: 50,
			allPages: true
		});
		const filteredKey = schedulingQueryKeys.publications('workspace-1', {
			status: 'draft',
			search: 'launch',
			limit: 50,
			allPages: true
		});
		const initial = publicationFixture();
		queryClient.setQueryData(sidebarKey, [initial]);
		queryClient.setQueryData(filteredKey, [initial]);

		const updated = {
			...initial,
			revision: 2,
			updated_at: '2026-09-01T10:05:00Z',
			source_text: 'Updated in composer'
		};
		mocks.put.mockResolvedValue({
			data: updated,
			response: new Response(null, { status: 200 })
		});

		await createComposerPublicationClient('workspace-1').update('publication-1', 1, {
			title: updated.title,
			content_profile: '',
			source_text: updated.source_text
		});

		expect(queryClient.getQueryData(sidebarKey)).toEqual([updated]);
		expect(queryClient.getQueryState(sidebarKey)?.isInvalidated).toBe(false);
		expect(queryClient.getQueryState(filteredKey)?.isInvalidated).toBe(true);
	});
});

function publicationFixture(): Publication {
	return {
		id: 'publication-1',
		workspace_id: 'workspace-1',
		title: 'Launch update',
		creation_preset: 'post',
		intent: 'post',
		content_profile: '',
		created_at: '2026-09-01T10:00:00Z',
		created_by: 'user-1',
		creation_source: 'web',
		source_text: 'We shipped it.',
		metadata: {},
		media: [],
		segments: [],
		renditions: [],
		repost_override: { mode: 'inherit' },
		random_delay_inherited: true,
		random_delay_minutes: 0,
		revision: 1,
		status: 'draft',
		updated_at: '2026-09-01T10:00:00Z'
	};
}
