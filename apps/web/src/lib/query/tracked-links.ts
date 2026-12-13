import {
	trackedLinkLibraryQueryOptions,
	trackedLinkQRQueryOptions,
	runWithCallerAbort,
	trackedLinkMutationCachePlan,
	trackedLinkReportQueryOptions,
	type LinkDomain,
	type TrackedLink,
	type TrackedLinkInput,
	type TrackedLinkLibrary,
	type TrackedLinkLibraryFilter,
	type TrackedLinkQueryAPI,
	type TrackedLinkReport,
	type TrackedLinkReportFilter,
	type TrackedLinkUpdate
} from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { UserFacingError } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import { captureQueryMutationSession } from '#lib/query/authorization-boundary.ts';
import { executeQueryCachePlan } from '#lib/query/cache-plan.ts';
import { queryClient } from '#lib/query/client.ts';
import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
import { throwIfProblem } from '#lib/query/run-mutation.ts';
import { queryGET } from '#lib/query/transport.ts';

export type {
	LinkDomain,
	TrackedLink,
	TrackedLinkInput,
	TrackedLinkLibrary,
	TrackedLinkPlacement,
	TrackedLinkReport,
	TrackedLinkStatus,
	TrackedLinkUpdate
} from '@openpost/query-catalog';

export type LinkDomainAction = 'add' | 'verify' | 'default' | 'disable';
export type LinkQRFormat = 'png' | 'svg';

/** The API sends `null` for an empty Go slice and plain strings for states. */
type Wire<T, Lists extends keyof T> = Omit<T, Lists | 'status'> & {
	[Key in Lists]?: T[Key] | null;
};
type WireLink = Wire<TrackedLink, 'tags' | 'targets'> & { status: string };
type WireDomain = Omit<LinkDomain, 'status'> & { status: string };

function linkStatus(status: string): TrackedLink['status'] {
	return status === 'paused' || status === 'archived' ? status : 'active';
}

function domainStatus(status: string): LinkDomain['status'] {
	return status === 'active' || status === 'disabled' ? status : 'pending';
}

function toLink({ targets, tags, status, ...fields }: WireLink): TrackedLink {
	const link: TrackedLink = { ...fields, status: linkStatus(status), tags: tags ?? [] };
	if (targets?.length) link.targets = targets;
	return link;
}

function toDomain(domain: WireDomain): LinkDomain {
	return { ...domain, status: domainStatus(domain.status) };
}

const trackedLinkQueryAPI: TrackedLinkQueryAPI = {
	async getLinkLibrary(workspaceId, filter, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.links_load_failed(),
			request: (requestSignal) =>
				client.GET('/workspaces/{workspace_id}/links', {
					params: {
						path: { workspace_id: workspaceId },
						query: {
							q: filter.q || undefined,
							origin: filter.origin,
							limit: filter.limit,
							offset: filter.offset
						}
					},
					signal: requestSignal
				})
		});
		return {
			...data,
			links: (data.links ?? []).map(toLink),
			domains: (data.domains ?? []).map(toDomain)
		};
	},
	async getLinkReport(workspaceId, filter, signal) {
		const { data } = await queryGET({
			signal,
			fallback: m.links_report_failed(),
			request: (requestSignal) =>
				client.GET('/workspaces/{workspace_id}/links/report', {
					params: {
						path: { workspace_id: workspaceId },
						query: {
							link_id: filter.link_id,
							publication_id: filter.publication_id,
							days: filter.days
						}
					},
					signal: requestSignal
				})
		});
		return {
			...data,
			daily: data.daily ?? [],
			breakdowns: data.breakdowns ?? [],
			links: (data.links ?? []).map(toLink),
			placements: data.placements ?? [],
			network: data.network ?? []
		};
	}
};

export const linkLibraryQuery = (workspaceId: string, filter?: TrackedLinkLibraryFilter) =>
	trackedLinkLibraryQueryOptions(trackedLinkQueryAPI, workspaceId, filter);

export const linkReportQuery = (workspaceId: string, filter?: TrackedLinkReportFilter) =>
	trackedLinkReportQueryOptions(trackedLinkQueryAPI, workspaceId, filter);

/** Reads through the shared cache, so the composer and the library agree. */
export function getLibrary(
	workspaceId: string,
	options?: TrackedLinkLibraryFilter
): Promise<TrackedLinkLibrary> {
	return queryClient.query(linkLibraryQuery(workspaceId, options));
}

async function mutate<T>(workspaceId: string, run: () => Promise<T>): Promise<T> {
	const session = captureQueryMutationSession();
	const value = await run();
	// The write already succeeded; a failed background refresh must not report it as failed.
	const plan = trackedLinkMutationCachePlan(workspaceId);
	await reconcileQueryMutation(queryClient, session, { cancel: plan.invalidate }).then((current) =>
		current ? executeQueryCachePlan(queryClient, plan) : undefined
	);
	return value;
}

/**
 * Creates up to 100 links in one atomic batch. Reuse `requestId` when retrying
 * an uncertain response, so the retry returns the links already created.
 */
export function createLinks(
	workspaceId: string,
	links: TrackedLinkInput[],
	requestId: string
): Promise<TrackedLink[]> {
	return mutate(workspaceId, async () => {
		const result = await client.POST('/workspaces/{workspace_id}/links', {
			params: { path: { workspace_id: workspaceId } },
			body: { request_id: requestId, links }
		});
		if (result.response.status === 402) throw new UserFacingError(m.links_limit_reached());
		throwIfProblem(result, m.links_create_failed());
		if (!result.data) throw new Error(m.links_create_failed());
		return (result.data.links ?? []).map(toLink);
	});
}

export function updateLink(
	workspaceId: string,
	id: string,
	link: TrackedLinkUpdate
): Promise<TrackedLink> {
	return mutate(workspaceId, async () => {
		const result = await client.PATCH('/workspaces/{workspace_id}/links/{id}', {
			params: { path: { workspace_id: workspaceId, id } },
			body: link
		});
		throwIfProblem(result, m.common_save_failed());
		if (!result.data) throw new Error(m.common_save_failed());
		return toLink(result.data);
	});
}

/** The full update body for a link, so a status change keeps every other field. */
export function linkUpdate(link: TrackedLink, change: Partial<TrackedLinkUpdate> = {}) {
	return {
		destination: link.destination,
		domain: link.domain,
		slug: link.slug,
		title: link.title,
		campaign: link.campaign,
		tags: link.tags,
		expires_at: link.expires_at,
		next_destination: link.next_destination,
		switch_at: link.switch_at,
		targets: link.targets,
		status: link.status,
		revision: link.revision,
		...change
	} satisfies TrackedLinkUpdate;
}

export function manageDomain(
	workspaceId: string,
	action: LinkDomainAction,
	hostname: string
): Promise<LinkDomain> {
	return mutate(workspaceId, async () => {
		const result = await client.POST('/workspaces/{workspace_id}/links/domains', {
			params: { path: { workspace_id: workspaceId } },
			body: { action, hostname }
		});
		throwIfProblem(result, m.links_domain_failed());
		if (!result.data) throw new Error(m.links_domain_failed());
		return toDomain(result.data);
	});
}

async function requestLinkQR(
	workspaceId: string,
	id: string,
	format: LinkQRFormat,
	signal: AbortSignal
): Promise<string> {
	const { data } = await queryGET({
		signal,
		fallback: m.links_qr_failed(),
		request: (requestSignal) =>
			client.GET('/workspaces/{workspace_id}/links/{id}/qr', {
				params: { path: { workspace_id: workspaceId, id }, query: { format } },
				signal: requestSignal
			})
	});
	return data.data_url;
}

export function getLinkQR(
	workspaceId: string,
	id: string,
	format: LinkQRFormat,
	signal: AbortSignal
) {
	return runWithCallerAbort(signal, () =>
		queryClient.query(trackedLinkQRQueryOptions(requestLinkQR, workspaceId, id, format))
	);
}
