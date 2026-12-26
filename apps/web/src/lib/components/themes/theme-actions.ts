import stableJSON from 'safe-stable-stringify';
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
import {
	withThemeFonts,
	type ThemeFile,
	type ThemeFontFace,
	type ThemeManifest
} from '@openpost/ui/themes/index';
import { UserFacingError } from '#lib/errors.ts';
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
		throw cause instanceof Error ? cause : new UserFacingError(failure);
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
			if (error || !data) throw new UserFacingError(failure);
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
			if (error || !data) throw new UserFacingError(failure);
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

function createTheme(scope: ThemeScope, manifest: ThemeManifest): Promise<Theme> {
	const failure = m.theme_library_create_failed();
	return runThemeWrite(
		scope,
		undefined,
		async () => {
			const session = captureQueryMutationSession();
			const { data, error } = await client.POST('/themes', {
				body: { organization_id: scope.organizationID, name: manifest.name, manifest }
			});
			if (error || !data) throw new UserFacingError(failure);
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
			if (error) throw new UserFacingError(failure);
		},
		failure
	);
}

async function writeDraft(
	scope: ThemeScope,
	current: Theme,
	manifest: ThemeManifest
): Promise<Theme> {
	if (!current.draft) throw new UserFacingError(m.theme_editor_draft_save_failed());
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
	if (error || !data) throw new UserFacingError(m.theme_editor_draft_save_failed());
	await storeTheme(scope, data, session);
	return data;
}

/** Saves the draft, then publishes it. Workspaces on this theme move to the new revision. */
export function publishTheme(
	scope: ThemeScope,
	current: Theme,
	manifest: ThemeManifest
): Promise<ThemeReference> {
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
			if (error || !data) throw new UserFacingError(failure);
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
			return { ...saved.summary.reference, version: data.revision };
		},
		failure
	);
}

async function uploadFont(scope: ThemeScope, font: ThemeFontFace, content: string) {
	const { data, error } = await client.POST('/theme-assets', {
		body: {
			organization_id: scope.organizationID,
			kind: 'font',
			name: `${font.family} ${font.weight}${font.style === 'italic' ? ' italic' : ''}`,
			media_type: 'font/woff2',
			font_family: font.family,
			font_style: font.style,
			font_weight: font.weight,
			license_acknowledged: true,
			content_base64: content
		}
	});
	if (error || !data) throw new UserFacingError(m.theme_editor_font_upload_failed());
	return data.id;
}

/** The fonts and pictures the organization already holds for these themes. */
export function themeResourceIDs(...themes: (Theme | undefined)[]): Set<string> {
	const manifests = themes.flatMap((theme) => [
		theme?.draft?.manifest,
		theme?.latest_published?.manifest
	]);
	return new Set(
		manifests.flatMap((manifest) =>
			manifest ? [...manifest.fonts, ...manifest.assets].map(({ id }) => id) : []
		)
	);
}

/**
 * Publishes a theme made elsewhere, as a new one or in place of `replaced`. Its fonts and pictures
 * are the files that came along and the ones in `kept`, which the organization already holds. The
 * caller has asked whether the new fonts may be used.
 */
export async function importTheme(
	scope: ThemeScope,
	{ theme, fonts: files }: ThemeFile,
	kept: Set<string>,
	replaced?: Theme
): Promise<ThemeReference> {
	const uploaded = new Map<string, string>();
	for (const font of theme.fonts) {
		const file = files.find(({ id }) => id === font.id);
		if (file && !kept.has(font.id)) uploaded.set(font.id, await uploadFont(scope, font, file.data));
	}
	const here = withThemeFonts(theme, ({ id }) => kept.has(id) || uploaded.has(id));
	const manifest: ThemeManifest = {
		...here,
		fonts: here.fonts.map((font) => {
			const id = uploaded.get(font.id) ?? font.id;
			return { ...font, id, sourceUrl: `asset:${id}` };
		}),
		assets: theme.assets.filter(({ id }) => kept.has(id))
	};
	if (replaced) return publishTheme(scope, replaced, manifest);
	const created = await createTheme(scope, manifest);
	try {
		return await publishTheme(scope, created, manifest);
	} catch (error) {
		// Nobody can pick a theme that was never published, and trying again would add another.
		await deleteTheme(scope, created.summary.reference.id).catch(() => undefined);
		throw error;
	}
}

/** Where an organization's own font or picture is read from, whichever theme it belongs to. */
export function themeResourceURL(organizationID: string, resourceID: string): string {
	return `/api/v1/theme-assets/${encodeURIComponent(resourceID)}/content?organization_id=${encodeURIComponent(organizationID)}`;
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
