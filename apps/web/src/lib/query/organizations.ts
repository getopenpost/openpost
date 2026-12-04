import { m } from '#lib/paraglide/messages.js';
import type { QueryClient } from '@tanstack/query-core';
import {
	organizationIdentityMutationCachePlan,
	type OrganizationQueryAPI
} from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { executeQueryCachePlan } from './cache-plan';
import { queryGET } from './transport';

type QueryTransport = Pick<typeof client, 'GET'>;

export function createOrganizationQueryAPI(transport: QueryTransport): OrganizationQueryAPI {
	return {
		async listOrganizations(signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_organizations(),
				request: (requestSignal) => transport.GET('/organizations', { signal: requestSignal })
			});
			return data ?? [];
		},
		async getOrganizationTeam(organizationId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_organization_team(),
				request: (requestSignal) =>
					transport.GET('/organizations/{id}/team', {
						params: { path: { id: organizationId } },
						signal: requestSignal
					})
			});
			return data;
		},
		async getOwnershipTransfer(organizationId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_organization_team(),
				request: (requestSignal) =>
					transport.GET('/organizations/{id}/ownership-transfer', {
						params: { path: { id: organizationId } },
						signal: requestSignal
					})
			});
			return data;
		},
		async listIdentityProviders(organizationId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_sso(),
				request: (requestSignal) =>
					transport.GET('/organizations/{organization_id}/identity-providers', {
						params: { path: { organization_id: organizationId } },
						signal: requestSignal
					})
			});
			return data ?? [];
		},
		async getSSOPolicy(organizationId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_sso(),
				request: (requestSignal) =>
					transport.GET('/organizations/{organization_id}/sso-policy', {
						params: { path: { organization_id: organizationId } },
						signal: requestSignal
					})
			});
			return data;
		},
		async listSSODomains(organizationId, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_sso(),
				request: (requestSignal) =>
					transport.GET('/organizations/{organization_id}/sso-domains', {
						params: { path: { organization_id: organizationId } },
						signal: requestSignal
					})
			});
			return data ?? [];
		},
		async listIdentityAuditEvents(organizationId, limit, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_audit(),
				request: (requestSignal) =>
					transport.GET('/organizations/{organization_id}/identity-audit-events', {
						params: {
							path: { organization_id: organizationId },
							query: { limit }
						},
						signal: requestSignal
					})
			});
			return data ?? [];
		},
		async listOrganizationAuditEvents(organizationId, query, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_audit(),
				request: (requestSignal) =>
					transport.GET('/organizations/{id}/audit-events', {
						params: { path: { id: organizationId }, query },
						signal: requestSignal
					})
			});
			return data;
		},
		async listInstanceAuditEvents(query, signal) {
			const { data } = await queryGET({
				signal,
				fallback: m.load_failed_audit(),
				request: (requestSignal) =>
					transport.GET('/admin/audit-events', {
						params: { query },
						signal: requestSignal
					})
			});
			return data;
		}
	};
}

export const organizationQueryAPI = createOrganizationQueryAPI(client);

export async function invalidateOrganizationIdentityDependencies(
	cache: Pick<QueryClient, 'invalidateQueries'>,
	organizationID: string
) {
	await executeQueryCachePlan(cache, organizationIdentityMutationCachePlan(organizationID));
}
