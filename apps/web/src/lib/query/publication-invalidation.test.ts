import { QueryClient } from '@tanstack/svelte-query';
import { openPostQueryKeys } from '@openpost/query-catalog';
import { describe, expect, it } from 'vitest';
import { createPublicationQueryInvalidationBridge } from './publication-invalidation';
import {
	PublicationInvalidationCoalescer,
	publicationInvalidationForWorkspace
} from '#lib/publication-invalidation.ts';

function seedQuery(client: QueryClient, queryKey: readonly unknown[]) {
	client.setQueryData(queryKey, { seeded: true });
}

function isInvalidated(client: QueryClient, queryKey: readonly unknown[]) {
	return client.getQueryState(queryKey)?.isInvalidated ?? false;
}

describe('publication query invalidation bridge', () => {
	it.each([
		{
			scopes: ['activity', 'drafts'] as const,
			activities: ['draft', 'scheduled'] as const,
			stale: ['draft', 'scheduled']
		},
		{
			scopes: ['activity'] as const,
			activities: ['draft'] as const,
			stale: ['draft']
		}
	])('refreshes only affected buckets for $activities', async ({ scopes, activities, stale }) => {
		const client = new QueryClient();
		const bridge = createPublicationQueryInvalidationBridge(client);
		const buckets = ['draft', 'scheduled', 'published', 'failed'] as const;
		for (const bucket of buckets)
			seedQuery(
				client,
				openPostQueryKeys.publications.activity('workspace-1', bucket, {
					limit: 40
				})
			);
		const jobs = openPostQueryKeys.jobs.failedPage('workspace-1', {
			limit: 50
		});
		seedQuery(client, jobs);
		await bridge.observe({
			revision: 1,
			entries: [
				{
					workspaceId: 'workspace-1',
					scopes: [...scopes],
					activities: [...activities],
					dateKeys: []
				}
			]
		});
		for (const bucket of buckets)
			expect(
				isInvalidated(
					client,
					openPostQueryKeys.publications.activity('workspace-1', bucket, {
						limit: 40
					})
				)
			).toBe(stale.includes(bucket));
		expect(isInvalidated(client, jobs)).toBe(false);
	});

	it('preserves draftsReconciled only when every coalesced draft invalidation reconciled in cache', () => {
		const coalescer = new PublicationInvalidationCoalescer();
		coalescer.add({ workspaceId: 'workspace-1', scopes: ['drafts'], draftsReconciled: true });
		coalescer.add({ workspaceId: 'workspace-1', scopes: ['drafts'], draftsReconciled: true });
		const reconciledBatch = coalescer.drain(1)!;
		expect(
			publicationInvalidationForWorkspace(reconciledBatch, 'workspace-1')?.draftsReconciled
		).toBe(true);

		coalescer.add({ workspaceId: 'workspace-1', scopes: ['drafts'], draftsReconciled: true });
		coalescer.add({ workspaceId: 'workspace-1', scopes: ['drafts'] });
		const mixedBatch = coalescer.drain(2)!;
		expect(
			publicationInvalidationForWorkspace(mixedBatch, 'workspace-1')?.draftsReconciled
		).toBeUndefined();
	});

	it.each([false, true])(
		'keeps broad invalidations when batched with exact buckets, wildcard=%s',
		async (wildcard) => {
			const client = new QueryClient();
			const bridge = createPublicationQueryInvalidationBridge(client);
			const key = openPostQueryKeys.publications.activity('workspace-1', 'published', {
				limit: 40
			});
			seedQuery(client, key);
			const coalescer = new PublicationInvalidationCoalescer();
			coalescer.add({
				workspaceId: wildcard ? '*' : 'workspace-1',
				scopes: ['activity']
			});
			coalescer.add({
				workspaceId: 'workspace-1',
				scopes: ['activity'],
				activities: ['scheduled']
			});
			const batch = coalescer.drain(1)!;
			const entry = publicationInvalidationForWorkspace(batch, 'workspace-1')!;
			await bridge.observe({ revision: 1, entries: [entry] });
			expect(isInvalidated(client, key)).toBe(true);
		}
	);

	it('keeps wildcard invalidation precise to Activity reads', async () => {
		const client = new QueryClient();
		const bridge = createPublicationQueryInvalidationBridge(client);
		const activity = openPostQueryKeys.publications.activity('workspace-1', 'failed', {
			limit: 40
		});
		const failedJobs = openPostQueryKeys.jobs.failedPage('workspace-2', {
			limit: 50
		});
		const detail = openPostQueryKeys.publications.detail('workspace-1', 'publication-1');
		const accounts = openPostQueryKeys.accounts('workspace-1');
		const capabilities = openPostQueryKeys.capabilities();

		for (const queryKey of [activity, failedJobs, detail, accounts, capabilities]) {
			seedQuery(client, queryKey);
		}

		await bridge.observe({
			revision: 3,
			entries: [
				{
					workspaceId: '*',
					scopes: ['activity'],
					activities: [],
					dateKeys: []
				},
				{
					workspaceId: 'workspace-1',
					scopes: ['drafts'],
					activities: [],
					dateKeys: []
				}
			]
		});

		expect(isInvalidated(client, activity)).toBe(true);
		expect(isInvalidated(client, failedJobs)).toBe(true);
		expect(isInvalidated(client, detail)).toBe(false);
		expect(isInvalidated(client, accounts)).toBe(false);
		expect(isInvalidated(client, capabilities)).toBe(false);
	});
});

describe('PublicationInvalidationCoalescer', () => {
	it('coalesces autosaves into one workspace-scoped batch', () => {
		const coalescer = new PublicationInvalidationCoalescer();
		coalescer.add({ workspaceId: 'workspace-1', scopes: ['drafts'] });
		coalescer.add({
			workspaceId: 'workspace-1',
			scopes: ['calendar', 'drafts'],
			dateKeys: ['2026-08-12', '2026-08-11']
		});
		coalescer.add({
			workspaceId: 'workspace-1',
			scopes: ['calendar'],
			dateKeys: ['2026-08-12']
		});

		expect(coalescer.drain(4)).toEqual({
			revision: 4,
			entries: [
				{
					workspaceId: 'workspace-1',
					scopes: ['calendar', 'drafts'],
					dateKeys: ['2026-08-11', '2026-08-12'],
					activities: []
				}
			]
		});
		expect(coalescer.drain(5)).toBeNull();
	});

	it('keeps workspace invalidations isolated while merging a global refresh', () => {
		const coalescer = new PublicationInvalidationCoalescer();
		coalescer.add({ workspaceId: 'workspace-1', scopes: ['calendar'] });
		coalescer.add({ workspaceId: 'workspace-2', scopes: ['drafts'] });
		coalescer.add();
		const batch = coalescer.drain(1);

		expect(batch).not.toBeNull();
		expect(publicationInvalidationForWorkspace(batch!, 'workspace-1')).toEqual({
			workspaceId: 'workspace-1',
			scopes: ['activity', 'calendar', 'drafts'],
			dateKeys: [],
			activities: []
		});
		expect(publicationInvalidationForWorkspace(batch!, 'workspace-3')).toEqual({
			workspaceId: 'workspace-3',
			scopes: ['activity', 'calendar', 'drafts'],
			dateKeys: [],
			activities: []
		});
	});

	it('merges exact activity buckets across coalesced moves', () => {
		const coalescer = new PublicationInvalidationCoalescer();
		coalescer.add({
			workspaceId: 'workspace-1',
			scopes: ['activity', 'calendar'],
			activities: ['scheduled']
		});
		coalescer.add({
			workspaceId: 'workspace-1',
			scopes: ['activity'],
			activities: ['failed', 'scheduled']
		});
		coalescer.add({ workspaceId: 'workspace-1', scopes: ['drafts'] });

		expect(coalescer.drain(7)).toEqual({
			revision: 7,
			entries: [
				{
					workspaceId: 'workspace-1',
					scopes: ['activity', 'calendar', 'drafts'],
					dateKeys: [],
					activities: ['failed', 'scheduled']
				}
			]
		});
	});
});
