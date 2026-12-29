import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import { openPostDesignFonts } from '#lib/design-fonts.ts';
import { apiProblem } from '#lib/errors.ts';
import { keepFirstPost, takeFirstPost } from '#lib/first-post.ts';
import { saveImageEditorBrandKit } from '#lib/image-editor/api.ts';
import { uploadMediaFile } from '#lib/media-upload-client.ts';
import { queryImageEditorBrandKit } from '#lib/query/image-editor.ts';
import { queryClient } from '#lib/query/client.ts';
import {
	captureQueryMutationSession,
	settleQueryMutationSession
} from '#lib/query/authorization-boundary.ts';
import { queryVoiceProfiles } from '#lib/query/voice-profiles.ts';
import { ui } from '#lib/stores/ui.svelte.ts';
import { voiceProfileQueryKeys } from '@openpost/query-catalog';
import type { WebsiteStart } from './start.svelte.ts';

type VoiceDefinition = components['schemas']['Definition'];

/** The longest trait a Voice Profile accepts. */
export const VOICE_LIMIT = 200;
const MAX_COLORS = 32;
const MAX_LOGOS = 12;
const MAX_TEXT_STYLES = 24;
const MAX_BACKGROUNDS = 16;

/** Families the design editors already have. Others need their file uploaded first. */
export function designFont(family: string) {
	const wanted = family.replace(/\s+variable$/i, '').toLowerCase();
	return openPostDesignFonts.find((font) => font.label.toLowerCase() === wanted);
}

function logoFile(dataURL: string, filename: string): File {
	const [head, body] = dataURL.split(',', 2);
	const bytes = Uint8Array.from(atob(body), (character) => character.charCodeAt(0));
	return new File([bytes], filename, { type: head.slice('data:'.length).split(';')[0] });
}

/**
 * Saves what the person kept through the owners of each part: brand kit, voice, drafts. A failed
 * save can be repeated. Finished parts are remembered here and not saved twice.
 */
export function websiteStartSaver(workspaceId: string, start: WebsiteStart) {
	let logoMediaId = '';
	let brandSaved = false;
	let voiceSaved = false;
	const drafted = new Set<string>();

	async function saveBrand(): Promise<void> {
		const { logo, colors, fonts, page } = start.found;
		if (!logo && !colors.length && !fonts.some(designFont)) return;
		if (logo && !logoMediaId) {
			// The upload boundary turns an SVG into a PNG before it leaves the browser.
			const file = logoFile(logo.data_url, logo.filename);
			logoMediaId = (await uploadMediaFile({ workspaceId, file, source: 'upload' })).id;
		}
		// Adds to the kit the workspace already has. Reading a site never removes from it.
		const kit = await queryImageEditorBrandKit(workspaceId);
		const known = new Set(kit.colors.map((color) => color.value.toLowerCase()));
		const added = colors.filter((color) => !known.has(color.value.toLowerCase()));
		const paper = colors.find((color) => color.role === 'background')?.value;
		const ink = colors.find((color) => color.role === 'text')?.value ?? '#171717';
		const styles = fonts.flatMap((family, index) => {
			const font = designFont(family);
			if (!font || kit.text_styles.some((style) => style.font_family === font.family)) return [];
			return [
				{
					id: crypto.randomUUID(),
					name: font.label,
					font_family: font.family,
					font_weight: index === 0 ? 700 : 400,
					font_style: 'normal' as const,
					font_size: index === 0 ? 72 : 36,
					color: ink,
					line_height: index === 0 ? 1.1 : 1.4,
					letter_spacing: 0
				}
			];
		});
		await saveImageEditorBrandKit({
			...kit,
			colors: [
				...kit.colors,
				...added.map(({ id, name, value }) => ({ id, name: name.trim() || value, value }))
			].slice(0, MAX_COLORS),
			backgrounds: (paper && !kit.backgrounds.includes(paper)
				? [...kit.backgrounds, paper]
				: kit.backgrounds
			).slice(0, MAX_BACKGROUNDS),
			text_styles: [...kit.text_styles, ...styles].slice(0, MAX_TEXT_STYLES),
			logos: (logoMediaId
				? [...kit.logos, { id: crypto.randomUUID(), media_id: logoMediaId, name: page?.name ?? '' }]
				: kit.logos
			).slice(0, MAX_LOGOS)
		});
	}

	async function saveVoice(): Promise<void> {
		const { voice, examples, page } = start.found;
		if (!voice.trim()) return;
		const definition: VoiceDefinition = {
			identity_summary: page?.description || page?.headline || '',
			preferred_language: page?.language ?? '',
			traits: [voice.trim().replace(/\s+/g, ' ').slice(0, VOICE_LIMIT)],
			examples: examples.map((text) => ({ text }))
		};
		const session = captureQueryMutationSession();
		const profiles = await queryVoiceProfiles(workspaceId);
		// A new workspace has one empty default voice. Teach that one, and never replace a taught one.
		const untaught = profiles.find(
			(profile) =>
				profile.is_default &&
				!profile.definition.examples?.length &&
				!profile.definition.corrections?.length &&
				!profile.definition.identity_summary
		);
		const taken = new Set(profiles.map((profile) => profile.name.toLowerCase()));
		const name = (page?.name || start.host).slice(0, 70);
		const result = untaught
			? await client.PUT('/voice-profiles/{id}', {
					params: { path: { id: untaught.id } },
					body: {
						workspace_id: workspaceId,
						name: untaught.name,
						definition,
						expected_revision: untaught.revision
					}
				})
			: await client.POST('/voice-profiles', {
					body: {
						workspace_id: workspaceId,
						name: taken.has(name.toLowerCase()) ? `${name} ${profiles.length + 1}` : name,
						is_default: false,
						definition
					}
				});
		settleQueryMutationSession(session, result.response);
		if (result.error || !result.data) throw apiProblem(result);
		await queryClient.invalidateQueries({ queryKey: voiceProfileQueryKeys.list(workspaceId) });
	}

	async function saveDraft(id: string, text: string): Promise<void> {
		if (drafted.has(id)) return;
		const { data, error, response } = await client.POST('/publications', {
			params: { header: { 'Idempotency-Key': `website-start-${id}` } },
			body: {
				workspace_id: workspaceId,
				title: '',
				content_profile: 'short_text',
				source_text: text,
				social_account_ids: []
			}
		});
		if (error || !data) throw apiProblem({ error, response });
		drafted.add(id);
	}

	async function saveDrafts(): Promise<void> {
		for (const post of start.found.posts)
			if (!post.removed && post.text.trim()) await saveDraft(post.id, post.text.trim());
		// Text pasted at sign-up was waiting for the composer, which this path does not open.
		const pasted = takeFirstPost(workspaceId);
		if (!pasted) return;
		try {
			await saveDraft(`first-post-${workspaceId}`, pasted);
		} catch (cause) {
			keepFirstPost(workspaceId, pasted);
			throw cause;
		}
	}

	async function save(): Promise<{ drafts: number }> {
		if (!brandSaved) await saveBrand();
		brandSaved = true;
		if (!voiceSaved) await saveVoice();
		voiceSaved = true;
		try {
			await saveDrafts();
		} finally {
			if (drafted.size)
				ui.invalidatePublications(
					{ workspaceId, scopes: ['drafts', 'activity'] },
					{ immediate: true }
				);
		}
		return { drafts: drafted.size };
	}

	let pending: ReturnType<typeof save> | undefined;
	return () =>
		(pending ??= save().finally(() => {
			pending = undefined;
		}));
}
