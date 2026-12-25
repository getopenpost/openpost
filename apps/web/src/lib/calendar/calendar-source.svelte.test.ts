import { afterEach, describe, expect, it, vi } from 'vitest';
import { CalendarDate } from '@internationalized/date';
import { flushSync } from 'svelte';
import type { SocialAccount } from '#lib/api/client.ts';
import type { CalendarItem, Publication } from './calendar-item.ts';
import { calendarRequestRange } from './calendar-range.ts';

const putMock = vi.fn();
const listPublicationsMock = vi.fn();
const loadWorkspaceAccountsMock = vi.fn();

vi.mock('#lib/api/client.ts', () => ({
	client: {
		PUT: (...args: unknown[]) => putMock(...args)
	}
}));

vi.mock('#lib/query/scheduling.ts', () => ({
	schedulingQueryAPI: {
		listPublications: (...args: unknown[]) => listPublicationsMock(...args)
	}
}));

vi.mock('#lib/api/performance-cache.ts', () => ({
	loadWorkspaceAccounts: (...args: unknown[]) => loadWorkspaceAccountsMock(...args)
}));

import { queryClient } from '#lib/query/client.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { CalendarSource } from './calendar-source.svelte.ts';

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
	putMock.mockReset();
	listPublicationsMock.mockReset();
	loadWorkspaceAccountsMock.mockReset();
	queryClient.clear();
});

describe('CalendarSource reconciliation', () => {
	it('reconciles a moved post in place without refetching publications or accounts', async () => {
		const initial = makePublication();
		const movedAt = '2026-09-12T14:00:00.000Z';
		const updated = makePublication({ revision: 2, scheduled_at: '2026-09-12T14:00:00Z' });
		const accounts: SocialAccount[] = [];
		workspaceCtx.workspaces = [{ id: 'ws-1', name: 'Main' } as never];

		listPublicationsMock.mockImplementation(async (wsId: string) =>
			wsId === 'ws-1' ? [initial] : []
		);
		loadWorkspaceAccountsMock.mockResolvedValue(accounts);
		putMock.mockResolvedValue({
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
			expect(listPublicationsMock).toHaveBeenCalledTimes(2);
			expect(loadWorkspaceAccountsMock).toHaveBeenCalledTimes(2);

			listPublicationsMock.mockClear();
			loadWorkspaceAccountsMock.mockClear();

			source.move(makeCalendarItem(initial), movedAt);
			await vi.waitFor(() => expect(putMock).toHaveBeenCalledOnce());
			await vi.waitFor(() => expect(source.saving.size).toBe(0));
			flushSync();

			expect(source.publications.find((pub) => pub.id === 'pub-1')?.revision).toBe(2);
			expect(source.publications.find((pub) => pub.id === 'pub-1')?.scheduled_at).toBe(movedAt);
			expect(listPublicationsMock).not.toHaveBeenCalled();
			expect(loadWorkspaceAccountsMock).not.toHaveBeenCalled();

			// External calendar invalidations only reload the affected workspace's posts, never accounts.
			ui.triggerRefresh({
				workspaceId: 'ws-2',
				scopes: ['calendar'],
				dateKeys: ['2026-09-15']
			});
			flushSync();
			await vi.waitFor(() => expect(listPublicationsMock).toHaveBeenCalledTimes(1));
			expect(listPublicationsMock.mock.calls[0]?.[0]).toBe('ws-2');
			expect(loadWorkspaceAccountsMock).not.toHaveBeenCalled();
		} finally {
			cleanup();
		}
	});

	it('finishes the first load when a post changes while it runs', async () => {
		workspaceCtx.workspaces = [{ id: 'ws-1', name: 'Main' } as never];
		loadWorkspaceAccountsMock.mockResolvedValue([]);
		let answerFirst!: (posts: Publication[]) => void;
		listPublicationsMock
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
			await vi.waitFor(() => expect(listPublicationsMock).toHaveBeenCalledOnce());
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
