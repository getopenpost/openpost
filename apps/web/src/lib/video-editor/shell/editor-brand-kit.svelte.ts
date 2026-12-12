/*
 * Provides the Workspace brand colors and fonts to the editor's pickers and
 * stores a chosen brand font in the project that requested it. Call during
 * component initialization: it sets Svelte context and starts effects.
 */
import { m } from '#lib/paraglide/messages.js';
import { showToast } from '#lib/toast.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { queryImageEditorBrandKit } from '#lib/query/image-editor.ts';
import {
	provideColorPickerPalette,
	type ColorPickerPreset
} from '@openpost/ui/components/color-picker-context.js';
import {
	provideEditorFontCatalog,
	type EditorFontSelection
} from '#lib/components/editor-font-context.ts';
import {
	loadEditorBrandFontsWithReport,
	loadEditorFontAsset,
	type EditorBrandFont
} from '#lib/editor-fonts.ts';
import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
import { editorFontAssetFamily } from '#lib/editor-font-identity.ts';
import { CloudVideoProjectRepository } from '../cloud/project-repository';
import { importCloudProjectFontFile } from '../cloud/import-project-assets';
import { editorSession } from '../editor.svelte';
import { importCollectedFont } from '../media/import.svelte';
import { mediaPool } from '../media/pool.svelte';
import type { Project, ProjectFontAsset } from '../project/types';
import { loadProjectFontAsset } from '../typography/project-font-assets';
import { getProject, updateProject } from '../workspace-fs/projects';

function fontFileExtension(mimeType: string): string {
	if (mimeType.includes('woff2')) return 'woff2';
	if (mimeType.includes('woff')) return 'woff';
	if (mimeType.includes('opentype')) return 'otf';
	return 'ttf';
}

export function provideEditorBrandKit(env: {
	readonly projectId: string;
	readonly cloudStorage: boolean;
}): void {
	let brandColors = $state.raw<ColorPickerPreset[]>([]);
	let brandFonts = $state.raw<EditorBrandFont[]>([]);
	let brandRequest = 0;
	let reportedMissingFontAssets = '';

	provideColorPickerPalette({
		get brandColors() {
			return brandColors;
		}
	});
	provideEditorFontCatalog({
		get brandFonts() {
			const workspaceFonts = brandFonts.map((font) => ({
				...font,
				selection_family: font.family
			}));
			const existingIDs = new Set(workspaceFonts.map((font) => font.media_id));
			const projectFonts = (editorSession.project?.fontAssets ?? [])
				.filter((font) => !existingIDs.has(font.id) && !existingIDs.has(font.sourceAssetId ?? ''))
				.map((font) => ({
					id: `project:${font.id}`,
					media_id: font.id,
					family: font.family,
					css_family: editorFontAssetFamily(font.family, font.id),
					selection_family: font.family,
					weight: font.weight,
					style: font.style
				}));
			return [...workspaceFonts, ...projectFonts];
		},
		prepareSelection
	});

	async function prepareSelection(
		selection: EditorFontSelection
	): Promise<EditorFontSelection | null> {
		if (!selection.assetID) return selection;
		const project = editorSession.project;
		if (!project) return null;
		const targetProjectID = project.id;
		const targetCloudStorage = env.cloudStorage;
		const targetWorkspaceID = workspaceCtx.currentWorkspace?.id ?? '';
		const targetCloudRepository = targetWorkspaceID
			? new CloudVideoProjectRepository<Project>(targetWorkspaceID)
			: null;
		const projectIsCurrent = (): boolean =>
			editorSession.project?.id === targetProjectID && env.projectId === targetProjectID;
		const retainFontInTargetProject = async (asset: ProjectFontAsset): Promise<boolean> => {
			if (projectIsCurrent()) {
				editorSession.registerProjectFontAsset(asset);
				return true;
			}
			if (targetCloudStorage && targetCloudRepository) {
				const target = await targetCloudRepository.get(targetProjectID);
				await targetCloudRepository.save(target, {
					...target.document,
					fontAssets: [
						...(target.document.fontAssets ?? []).filter((font) => font.id !== asset.id),
						asset
					]
				});
				return false;
			}
			const target = await getProject(targetProjectID);
			if (target) {
				await updateProject(targetProjectID, {
					fontAssets: [...(target.fontAssets ?? []).filter((font) => font.id !== asset.id), asset]
				});
			}
			return false;
		};
		try {
			const savedFont = (project.fontAssets ?? []).find(
				(asset) => asset.id === selection.assetID || asset.sourceAssetId === selection.assetID
			);
			const savedMedia = savedFont ? mediaPool.get(savedFont.id) : undefined;
			if (savedFont && savedMedia) {
				await loadProjectFontAsset(savedFont, savedMedia);
				if (!projectIsCurrent()) return null;
				return {
					family: savedFont.family,
					assetID: savedFont.id,
					weight: savedFont.weight,
					style: savedFont.style
				};
			}
			const sourceMarker = `--brand-${selection.assetID}.`;
			const existingMedia = mediaPool.mediaList.find(
				(media) =>
					media.tags.includes('font') &&
					(media.attribution?.sourceId === selection.assetID ||
						media.fileName.includes(sourceMarker))
			);
			if (existingMedia) {
				await loadProjectFontAsset(
					{
						id: existingMedia.id,
						family: selection.family,
						weight: selection.weight ?? 400,
						style: selection.style ?? 'normal'
					},
					existingMedia
				);
				const targetIsCurrent = await retainFontInTargetProject({
					id: existingMedia.id,
					sourceAssetId: selection.assetID,
					family: selection.family,
					weight: selection.weight ?? 400,
					style: selection.style ?? 'normal'
				});
				if (!targetIsCurrent) return null;
				return { ...selection, assetID: existingMedia.id };
			}
			const response = await fetch(getAuthenticatedMediaURL(`/media/${selection.assetID}`), {
				credentials: 'include'
			});
			if (!response.ok) throw new Error(`Font download failed (${response.status})`);
			const blob = await response.blob();
			const mimeType = blob.type || response.headers.get('content-type') || 'font/ttf';
			const safeFamily = selection.family.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '');
			const file = new File(
				[blob],
				`${safeFamily || 'project-font'}-${selection.weight ?? 400}--brand-${selection.assetID}.${fontFileExtension(mimeType)}`,
				{ type: mimeType, lastModified: Date.now() }
			);
			if (!projectIsCurrent()) return null;
			const media = targetCloudStorage
				? targetCloudRepository
					? await importCloudProjectFontFile({
							projectId: targetProjectID,
							repository: targetCloudRepository,
							file
						})
					: null
				: await importCollectedFont(file, {
						projectId: targetProjectID,
						attribution: {
							provider: 'OpenPost brand kit',
							sourceId: selection.assetID,
							license: 'Workspace asset'
						}
					});
			if (!media) throw new Error('A workspace is required to store this font');
			await loadEditorFontAsset({
				assetID: media.id,
				family: selection.family,
				weight: selection.weight,
				style: selection.style,
				blob
			});
			const targetIsCurrent = await retainFontInTargetProject({
				id: media.id,
				sourceAssetId: selection.assetID,
				family: selection.family,
				weight: selection.weight ?? 400,
				style: selection.style ?? 'normal'
			});
			if (!targetIsCurrent) return null;
			return { ...selection, assetID: media.id };
		} catch {
			showToast(m.brand_font_missing_recovery(), 'error');
			return null;
		}
	}

	$effect(() => {
		const workspaceId = workspaceCtx.currentWorkspace?.id ?? '';
		const request = ++brandRequest;
		if (!workspaceId) {
			brandColors = [];
			brandFonts = [];
			return;
		}
		void queryImageEditorBrandKit(workspaceId)
			.then(async (kit) => {
				const fontReport = await loadEditorBrandFontsWithReport(kit);
				if (request !== brandRequest) return;
				brandColors = kit.colors;
				const failedFontIDs = new Set(fontReport.failed.map((failure) => failure.mediaID));
				brandFonts = kit.fonts.filter((font) => !failedFontIDs.has(font.media_id));
				if (fontReport.failed.length > 0) showToast(m.brand_font_missing_recovery(), 'error');
			})
			.catch(() => {
				if (request !== brandRequest) return;
				brandColors = [];
				brandFonts = [];
			});
	});

	$effect(() => {
		const key = editorSession.missingFontAssetIds.toSorted().join(':');
		if (!key) {
			reportedMissingFontAssets = '';
			return;
		}
		if (key === reportedMissingFontAssets) return;
		reportedMissingFontAssets = key;
		showToast(m.brand_font_missing_recovery(), 'error');
	});
}
