import { afterEach, describe, expect, it, vi } from 'vitest';
import { CalendarDate } from '@internationalized/date';
import { flushSync } from 'svelte';
import { client, type Workspace } from '#lib/api/client.ts';
import { queryAPI } from '#lib/query/api.ts';
import { queryClient } from '#lib/query/client.ts';
import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import type { CalendarItem, Publication } from './calendar-item.ts';
import { calendarRequestRange } from './calendar-range.ts';
import { CalendarSource } from './calendar-source.svelte.ts';

const workspace: Workspace = {
	id: 'ws-1',
	name: 'Main',
	avatar_url: '',
	color: '#f97316',
	created_at: '2026-09-01T10:00:00Z',
	organization_id: '',
	organization_name: '',
	organization_role: 'owner',
	role: 'admin',
	can_edit: true,
	can_connect: true,
	can_approve: true,
	sso_required: false,
	sso_authenticated: true,
	sso_identity_linked: true,
	review_only_access: false
};

function makePublication(overrides: Partial<Publication> = {}): Publication {
	return {
		id: 'pub-1',
		workspace_id: 'ws-1',
		created_by: 'user-1',
		title: 'Launch post',
		intent: 'post',
		creation_preset: 'post',
		creation_source: 'web',
		content_profile: 'text',
		source_text: 'Launch post',
		status: 'scheduled',
		revision: 1,
		scheduled_at: '2026-09-10T10:00:00.000Z',
		random_delay_minutes: 0,
		random_delay_inherited: true,
		metadata: {},
		created_at: '2026-09-01T10:00:00.000Z',
		updated_at: '2026-09-01T10:00:00.000Z',
		renditions: [],
		segments: [],
		media: [],
		repost_override: { mode: 'inherit' },
		...overrides
	};
}

function makeCalendarItem(publication: Publication): CalendarItem {
	return {
		id: publication.id,
		key: publication.id,
		href: `/publications/${publication.id}`,
		workspaceId: publication.workspace_id,
		title: publication.title,
		state: 'scheduled',
		status: publication.status,
		occursAt: publication.scheduled_at ?? '',
		dayKey: '2026-09-10',
		minutes: 600,
		movable: true,
		accounts: [],
		platforms: [],
		imageId: '',
		review: null
	};
}

afterEach(() => {
	vi.restoreAllMocks();
	ui.publicationInvalidations = { revision: 0, entries: [] };
	workspaceCtx.workspaces = [];
	queryClient.clear();
});

describe('CalendarSource reconciliation', () => {
	it('keeps a confirmed move when an earlier calendar refresh finishes late', async () => {
		workspaceCtx.workspaces = [workspace];
		vi.spyOn(queryAPI, 'listAccounts').mockResolvedValue([]);
		const initial = makePublication();
		const at = '2026-09-11T12:15:00.000Z';
		const updated = makePublication({ scheduled_at: at, revision: 2 });
		const delayed = Promise.withResolvers<Publication[]>();
		const list = vi
			.spyOn(schedulingQueryAPI, 'listPublications')
			.mockResolvedValueOnce([initial])
			.mockReturnValueOnce(delayed.promise)
			.mockResolvedValue([updated]);
		vi.spyOn(client, 'PUT').mockResolvedValue({
			data: updated,
			error: undefined,
			response: new Response()
		});
		const range = calendarRequestRange(
			new CalendarDate(2026, 9, 1),
			new CalendarDate(2026, 9, 30),
			'UTC'
		);
		let source!: CalendarSource;
		const cleanup = $effect.root(() => {
			source = new CalendarSource({
				range: () => range,
				workspaceIds: () => ['ws-1'],
				key: () => 'ws-1:2026-09',
				timeZone: () => 'UTC',
				formatInstant: (value) => value
			});
		});
		try {
			await vi.waitFor(() => expect(source.ready).toBe(true));
			const refresh = source.load(true);
			await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
			source.move(makeCalendarItem(initial), at);
			await vi.waitFor(() => expect(source.saving.size).toBe(0));
			delayed.resolve([initial]);
			await refresh;
			await vi.waitFor(() => expect(source.loading).toBe(false));
			expect(source.error).toBe('');
			expect(source.publications).toMatchObject([{ revision: 2, scheduled_at: at }]);
			await source.load();
			expect(source.publications).toMatchObject([{ revision: 2, scheduled_at: at }]);
		} finally {
			cleanup();
		}
	});

	it('submits a sidebar draft once while its first drop is still saving', async () => {
		workspaceCtx.workspaces = [workspace];
		vi.spyOn(queryAPI, 'listAccounts').mockResolvedValue([]);
		vi.spyOn(schedulingQueryAPI, 'listPublications').mockResolvedValue([]);
		const planned = makePublication({ status: 'draft', revision: 2 });
		const put = vi
			.spyOn(client, 'PUT')
			.mockResolvedValue({ data: planned, error: undefined, response: new Response() });
		const range = calendarRequestRange(
			new CalendarDate(2026, 9, 1),
			new CalendarDate(2026, 9, 30),
			'UTC'
		);
		let source!: CalendarSource;
		const cleanup = $effect.root(() => {
			source = new CalendarSource({
				range: () => range,
				workspaceIds: () => ['ws-1'],
				key: () => 'ws-1:2026-09',
				timeZone: () => 'UTC',
				formatInstant: (value) => value
			});
		});
		try {
			await vi.waitFor(() => expect(source.ready).toBe(true));
			const draft = {
				id: planned.id,
				workspaceId: 'ws-1',
				revision: 1,
				title: planned.title,
				scheduledAt: ''
			};
			await Promise.all([
				source.plan(draft, planned.scheduled_at!),
				source.plan(draft, planned.scheduled_at!)
			]);
			expect(put).toHaveBeenCalledOnce();
		} finally {
			cleanup();
		}
	});

	it('reconciles a moved post in place without refetching publications or accounts', async () => {
		const initial = makePublication();
		const movedAt = '2026-09-12T14:00:00.000Z';
		const updated = makePublication({ revision: 2, scheduled_at: '2026-09-12T14:00:00Z' });
		workspaceCtx.workspaces = [workspace];

		const listPublications = vi
			.spyOn(schedulingQueryAPI, 'listPublications')
			.mockImplementation(async (id) => (id === 'ws-1' ? [initial] : []));
		const listAccounts = vi.spyOn(queryAPI, 'listAccounts').mockResolvedValue([]);
		const put = vi.spyOn(client, 'PUT').mockResolvedValue({
			data: updated,
			error: undefined,
			response: new Response(null, { status: 200 })
		});

		const range = calendarRequestRange(
			new CalendarDate(2026, 9, 1),
			new CalendarDate(2026, 9, 30),
			'UTC'
		);

		let source!: CalendarSource;
		const cleanup = $effect.root(() => {
			source = new CalendarSource({
				range: () => range,
				workspaceIds: () => ['ws-1', 'ws-2'],
				key: () => 'ws-1,ws-2:2026-09',
				timeZone: () => 'UTC',
				formatInstant: (at) => at
			});
		});

		try {
			await vi.waitFor(() => expect(source.ready).toBe(true));
			expect(listPublications).toHaveBeenCalledTimes(2);
			expect(listAccounts).toHaveBeenCalledTimes(2);

			listPublications.mockClear();
			listAccounts.mockClear();

			source.move(makeCalendarItem(initial), movedAt);
			await vi.waitFor(() => expect(put).toHaveBeenCalledOnce());
			await vi.waitFor(() => expect(source.saving.size).toBe(0));
			flushSync();

			expect(source.publications.find((pub) => pub.id === 'pub-1')?.revision).toBe(2);
			expect(source.publications.find((pub) => pub.id === 'pub-1')?.scheduled_at).toBe(movedAt);
			expect(listPublications).not.toHaveBeenCalled();
			expect(listAccounts).not.toHaveBeenCalled();

			// External calendar invalidations only reload the affected workspace's posts, never accounts.
			ui.triggerRefresh({
				workspaceId: 'ws-2',
				scopes: ['calendar'],
				dateKeys: ['2026-09-15']
			});
			flushSync();
			await vi.waitFor(() => expect(listPublications).toHaveBeenCalledTimes(1));
			expect(listPublications.mock.calls[0]?.[0]).toBe('ws-2');
			expect(listAccounts).not.toHaveBeenCalled();
		} finally {
			cleanup();
		}
	});

	it('finishes the first load when a post changes while it runs', async () => {
		workspaceCtx.workspaces = [workspace];
		vi.spyOn(queryAPI, 'listAccounts').mockResolvedValue([]);
		let answerFirst!: (posts: Publication[]) => void;
		const listPublications = vi
			.spyOn(schedulingQueryAPI, 'listPublications')
			.mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)))
			.mockResolvedValue([makePublication()]);
		const range = calendarRequestRange(
			new CalendarDate(2026, 9, 1),
			new CalendarDate(2026, 9, 30),
			'UTC'
		);
		let source!: CalendarSource;
		const cleanup = $effect.root(() => {
			source = new CalendarSource({
				range: () => range,
				workspaceIds: () => ['ws-1'],
				key: () => 'ws-1:2026-09',
				timeZone: () => 'UTC',
				formatInstant: (at) => at
			});
		});
		try {
			await vi.waitFor(() => expect(listPublications).toHaveBeenCalledOnce());
			ui.triggerRefresh({ workspaceId: 'ws-1', scopes: ['calendar'], dateKeys: ['2026-09-15'] });
			flushSync();
			answerFirst([]);
			await vi.waitFor(() => expect(source.loading).toBe(false));
			expect(source.ready).toBe(true);
			expect(source.publications.map(({ id }) => id)).toEqual(['pub-1']);
		} finally {
			cleanup();
		}
	});
});
