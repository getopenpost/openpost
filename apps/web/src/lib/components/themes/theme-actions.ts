import { themeMutationCachePlan } from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent
} from '#lib/query/authorization-boundary.ts';
import { queryClient } from '#lib/query/client.ts';
import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
import { themeOrganizationThemeOptions, themeSettingsOptions } from '#lib/query/themes.ts';
import { m } from '#lib/paraglide/messages.js';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import type { ThemeManifest } from '#lib/themes/index.ts';
import type { ThemeFontUploadInput } from './theme-editor-types';
import type { ThemeReference } from './theme-library-model';

type Theme = components['schemas']['Theme'];
type ThemeSettings = components['schemas']['ThemeSettings'];

/** The workspace whose query keys hold the theme reads, and the organization that owns the themes. */
export interface ThemeScope {
	workspaceID: string;
	organizationID: string;
}

function organizationWorkspaceIDs(scope: ThemeScope): string[] {
	return [
		...new Set([
			scope.workspaceID,
			...workspaceCtx.workspaces
				.filter((workspace) => workspace.organization_id === scope.organizationID)
				.map((workspace) => workspace.id)
		])
	];
}

/**
 * Runs a theme write, then marks every theme read in the organization stale.
 * Publishing and defaults move several workspaces at once, so each one refetches.
 */
async function runThemeWrite<T>(
	scope: ThemeScope,
	themeID: string | undefined,
	action: () => Promise<T>,
	failure: string
): Promise<T> {
	const session = captureQueryMutationSession();
	let result: T;
	try {
		result = await action();
	} catch (cause) {
		throw cause instanceof Error ? cause : new Error(failure);
	}
	const invalidate = organizationWorkspaceIDs(scope).flatMap(
		(id) => themeMutationCachePlan(id, themeID).invalidate
	);
	await reconcileQueryMutation(queryClient, session, {
		invalidate: invalidate.map((filter) => ({ ...filter, refetchType: 'none' }))
	});
	if (queryMutationSessionIsCurrent(session))
		for (const filter of invalidate) void queryClient.refetchQueries({ ...filter, type: 'active' });
	return result;
}

async function storeTheme(
	scope: ThemeScope,
	theme: Theme,
	session = captureQueryMutationSession()
) {
	const queryKey = themeOrganizationThemeOptions(
		scope.workspaceID,
		scope.organizationID,
		theme.summary.reference.id
	).queryKey;
	await reconcileQueryMutation(queryClient, session, {
		cancel: [{ queryKey, exact: true }],
		reconcile: () => queryClient.setQueryData(queryKey, theme)
	});
}

/** Points one workspace at a theme, or back at the organization default when `reference` is null. */
export function assignWorkspaceTheme(
	scope: ThemeScope,
	workspaceID: string,
	reference: ThemeReference | null
) {
	const failure = m.theme_library_workspace_change_failed();
	return runThemeWrite(
		scope,
		undefined,
		async () => {
			const session = captureQueryMutationSession();
			const { data, error } = await client.PUT('/theme-assignments/{workspace_id}', {
				params: { path: { workspace_id: workspaceID } },
				body: reference ? { reference } : {}
			});
			if (error || !data) throw new Error(failure);
			const queryKey = themeSettingsOptions(workspaceID).queryKey;
			await reconcileQueryMutation(queryClient, session, {
				cancel: [{ queryKey, exact: true }],
				reconcile: () => queryClient.setQueryData(queryKey, data)
			});
		},
		failure
	);
}

export function updateOrganizationThemeSettings(
	scope: ThemeScope,
	input: { defaultReference: ThemeReference; assignmentsLocked: boolean }
) {
	const failure = m.theme_library_default_change_failed();
	return runThemeWrite(
		scope,
		undefined,
		async () => {
			const session = captureQueryMutationSession();
			const { data, error } = await client.PUT('/theme-settings/organization', {
				body: {
					organization_id: scope.organizationID,
					default_reference: input.defaultReference,
					assignments_locked: input.assignmentsLocked
				}
			});
			if (error || !data) throw new Error(failure);
			const keys = organizationWorkspaceIDs(scope).map((id) => themeSettingsOptions(id).queryKey);
			await reconcileQueryMutation(queryClient, session, {
				cancel: keys.map((queryKey) => ({ queryKey, exact: true })),
				reconcile: () => {
					for (const queryKey of keys)
						queryClient.setQueryData<ThemeSettings>(queryKey, (current) => {
							if (!current) return current;
							const workspaceSelection = data.assignments_locked
								? undefined
								: current.workspace_selection;
							return {
								...current,
								organization_default: data.default_reference,
								assignments_locked: data.assignments_locked,
								workspace_selection: workspaceSelection,
								effective_selection: workspaceSelection ?? data.default_reference
							};
						});
				}
			});
		},
		failure
	);
}

/** Creates a draft theme from a built-in theme or from a full manifest. */
export function createTheme(
	scope: ThemeScope,
	input: { name: string; builtInID?: string; manifest?: ThemeManifest }
): Promise<Theme> {
	const failure = m.theme_library_create_failed();
	return runThemeWrite(
		scope,
		undefined,
		async () => {
			const session = captureQueryMutationSession();
			const { data, error } = await client.POST('/themes', {
				body: {
					organization_id: scope.organizationID,
					name: input.name,
					...(input.builtInID
						? { duplicate_built_in_id: input.builtInID }
						: { manifest: input.manifest })
				}
			});
			if (error || !data) throw new Error(failure);
			await storeTheme(scope, data, session);
			return data;
		},
		failure
	);
}

export function deleteTheme(scope: ThemeScope, themeID: string) {
	const failure = m.theme_library_delete_failed();
	return runThemeWrite(
		scope,
		themeID,
		async () => {
			const { error } = await client.DELETE('/themes/{id}', {
				params: {
					path: { id: themeID },
					query: { organization_id: scope.organizationID, confirm: true }
				}
			});
			if (error) throw new Error(failure);
		},
		failure
	);
}

async function writeDraft(
	scope: ThemeScope,
	current: Theme,
	manifest: ThemeManifest
): Promise<Theme> {
	if (!current.draft) throw new Error(m.theme_editor_draft_save_failed());
	const session = captureQueryMutationSession();
	const { data, error } = await client.PUT('/themes/{id}/draft', {
		params: { path: { id: current.summary.reference.id } },
		body: {
			organization_id: scope.organizationID,
			expected_revision: current.draft.revision,
			name: manifest.name,
			manifest
		}
	});
	if (error || !data) throw new Error(m.theme_editor_draft_save_failed());
	await storeTheme(scope, data, session);
	return data;
}

export function saveThemeDraft(scope: ThemeScope, current: Theme, manifest: ThemeManifest) {
	return runThemeWrite(
		scope,
		current.summary.reference.id,
		() => writeDraft(scope, current, manifest),
		m.theme_editor_draft_save_failed()
	);
}

/** Saves the draft, then publishes it. Workspaces on this theme move to the new revision. */
export function publishTheme(scope: ThemeScope, current: Theme, manifest: ThemeManifest) {
	const failure = m.theme_editor_publish_failed();
	return runThemeWrite(
		scope,
		current.summary.reference.id,
		async () => {
			const session = captureQueryMutationSession();
			const saved = await writeDraft(scope, current, manifest);
			const { data, error } = await client.POST('/themes/{id}/publish', {
				params: { path: { id: saved.summary.reference.id } },
				body: {
					organization_id: scope.organizationID,
					expected_draft_revision: saved.draft?.revision ?? 0,
					expected_published_revision: saved.summary.published_revision ?? 0
				}
			});
			if (error || !data) throw new Error(failure);
			await storeTheme(
				scope,
				{
					...saved,
					latest_published: data,
					summary: {
						...saved.summary,
						reference: { ...saved.summary.reference, version: data.revision },
						published_revision: data.revision
					}
				},
				session
			);
		},
		failure
	);
}

/** Republishes an earlier revision and makes it the draft. Returns the new draft manifest. */
export function rollbackTheme(scope: ThemeScope, current: Theme, revision: number) {
	const failure = m.theme_editor_restore_failed();
	return runThemeWrite(
		scope,
		current.summary.reference.id,
		async () => {
			if (!current.draft) throw new Error(failure);
			const session = captureQueryMutationSession();
			const { data, error } = await client.POST('/themes/{id}/rollback', {
				params: { path: { id: current.summary.reference.id } },
				body: {
					organization_id: scope.organizationID,
					source_revision: revision,
					expected_draft_revision: current.draft.revision,
					expected_published_revision: current.summary.published_revision ?? 0
				}
			});
			if (error || !data) throw new Error(failure);
			// Restore advances the published head and replaces the draft with its next revision.
			const draftRevision = current.draft.revision + 1;
			const manifest: ThemeManifest = { ...data.manifest, revision: `draft-${draftRevision}` };
			await storeTheme(
				scope,
				{
					...current,
					latest_published: data,
					draft: {
						...current.draft,
						revision: draftRevision,
						manifest,
						updated_by: data.published_by,
						updated_at: data.published_at
					},
					summary: {
						...current.summary,
						name: data.manifest.name,
						reference: { ...current.summary.reference, version: data.revision },
						published_revision: data.revision,
						draft_revision: draftRevision
					}
				},
				session
			);
			return manifest;
		},
		failure
	);
}

async function fileBase64(file: File): Promise<string> {
	const bytes = new Uint8Array(await file.arrayBuffer());
	let binary = '';
	for (let offset = 0; offset < bytes.length; offset += 0x8000)
		binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
	return btoa(binary);
}

/** Uploads a WOFF2 face, adds it to the draft and saves. Returns the saved manifest. */
export function uploadThemeFont(
	scope: ThemeScope,
	current: Theme,
	file: File,
	input: ThemeFontUploadInput,
	draft: ThemeManifest
) {
	const failure = m.theme_editor_font_upload_failed();
	return runThemeWrite(
		scope,
		current.summary.reference.id,
		async () => {
			const { data, error } = await client.POST('/theme-assets', {
				body: {
					organization_id: scope.organizationID,
					kind: 'font',
					name: `${input.family} ${input.weight}${input.style === 'italic' ? ' italic' : ''}`,
					media_type: 'font/woff2',
					font_family: input.family,
					font_style: input.style,
					font_weight: input.weight,
					license_acknowledged: input.licenseAcknowledged,
					content_base64: await fileBase64(file)
				}
			});
			if (error || !data) throw new Error(failure);
			const next: ThemeManifest = {
				...draft,
				fonts: [
					...draft.fonts,
					{
						id: data.id,
						family: input.family,
						sourceUrl: `asset:${data.id}`,
						format: 'woff2',
						weight: input.weight,
						style: input.style,
						display: input.display
					}
				]
			};
			const saved = await writeDraft(scope, current, next);
			if (!saved.draft) throw new Error(failure);
			return saved.draft.manifest;
		},
		failure
	);
}

/** Drops a font or image from the draft and saves. The stored file stays for other themes. */
export function removeThemeResource(
	scope: ThemeScope,
	current: Theme,
	resourceID: string,
	draft: ThemeManifest
) {
	const failure = m.theme_editor_draft_save_failed();
	return runThemeWrite(
		scope,
		current.summary.reference.id,
		async () => {
			const saved = await writeDraft(scope, current, {
				...draft,
				fonts: draft.fonts.filter((font) => font.id !== resourceID),
				assets: draft.assets.filter((asset) => asset.id !== resourceID)
			});
			if (!saved.draft) throw new Error(failure);
			return saved.draft.manifest;
		},
		failure
	);
}

/** The organization-scoped URL the editor preview stages uploaded fonts and images from. */
export function themeResourcePreviewURL(organizationID: string, resourceID: string): string {
	return `/api/v1/theme-assets/${encodeURIComponent(resourceID)}/content?organization_id=${encodeURIComponent(organizationID)}`;
}

function stableJSON(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stableJSON).join(',')}]`;
	if (value && typeof value === 'object')
		return `{${Object.keys(value)
			.sort()
			.map((key) => `${JSON.stringify(key)}:${stableJSON((value as Record<string, unknown>)[key])}`)
			.join(',')}}`;
	return JSON.stringify(value);
}

/**
 * Whether the saved draft differs from the published revision. Draft and
 * published revision numbers count independently, so compare content.
 */
export function hasUnpublishedChanges(theme: Theme): boolean {
	const draft = theme.draft?.manifest;
	const published = theme.latest_published?.manifest;
	if (!draft || !published) return false;
	return stableJSON({ ...draft, revision: '' }) !== stableJSON({ ...published, revision: '' });
}
