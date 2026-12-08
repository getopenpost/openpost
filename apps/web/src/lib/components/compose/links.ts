import { z } from 'zod';
import { firstComposerURL } from './composer-links';
import type { ComposerSettings } from './settings-types';

// Link behavior by canonical platform key. Kept together so preview,
// serialization, and composer link rules stay aligned when a provider changes.
const NATIVE_URL_SETTING_PROVIDERS = new Set([
	'linkedin',
	'facebook',
	'threads',
	'x',
	'mastodon',
	'pixelfed',
	'lemmy',
	'piefed'
]);

const MEDIA_TEXT_LINK_PROVIDERS = new Set([
	'x',
	'threads',
	'mastodon',
	'linkedin',
	'facebook',
	'instagram'
]);

const TEXT_URL_APPEND_PROVIDERS = new Set(['x', 'threads', 'mastodon', 'pixelfed']);

const INLINE_LINK_CARD_PROVIDERS = new Set(['x', 'mastodon', 'pixelfed']);

export function stripsLegacyMediaTextLink(provider: string): boolean {
	return MEDIA_TEXT_LINK_PROVIDERS.has(provider);
}

export function appendsLinkToTextPreview(provider: string): boolean {
	return TEXT_URL_APPEND_PROVIDERS.has(provider);
}

export function prefersInlineURLForLinkCard(provider: string): boolean {
	return INLINE_LINK_CARD_PROVIDERS.has(provider);
}

export function shouldSuppressPreviewLink(
	provider: string,
	mediaCount: number,
	linkDraft: LinkDraft | undefined,
	accountID: string,
	hasNativeOrCustomPoll: boolean
): boolean {
	if (
		mediaCount > 0 &&
		(provider !== 'bluesky' || linkChoice(linkDraft, accountID).mode === 'post')
	) {
		return true;
	}
	if (hasNativeOrCustomPoll && provider !== 'bluesky') {
		return true;
	}
	return false;
}

export const linkDraftSchema = z.object({
	destinations: z.record(
		z.string(),
		z.object({
			mode: z.enum(['post', 'custom', 'legacy']),
			url: z.string().optional()
		})
	)
});
export type LinkDraft = z.infer<typeof linkDraftSchema>;
export type LinkChoice = LinkDraft['destinations'][string];

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Reads the canonical API/draft JSON boundary.
export function readLinkDraft(settings: unknown): LinkDraft | undefined {
	const parsed = z.object({ link: linkDraftSchema }).safeParse(settings);
	return parsed.success ? parsed.data.link : undefined;
}

export function linkChoice(value: LinkDraft | undefined, accountID: string): LinkChoice {
	return value ? (value.destinations[accountID] ?? { mode: 'post' }) : { mode: 'legacy' };
}

export function linkURL(
	value: LinkDraft | undefined,
	accountID: string,
	body: string,
	settings: ComposerSettings
): string {
	const choice = linkChoice(value, accountID);
	if (choice.mode === 'post') return firstComposerURL(body);
	if (choice.mode === 'custom') return choice.url?.trim() ?? '';
	return String(settings.url || settings.link_url || firstComposerURL(body));
}

export function resolveLinkPreview(
	value: LinkDraft | undefined,
	accountID: string,
	provider: string,
	body: string,
	settings: ComposerSettings,
	mediaCount: number
): ComposerSettings {
	if (linkChoice(value, accountID).mode === 'legacy') return settings;
	const next: ComposerSettings = { ...settings, url: '', link_url: '' };
	const target = linkURL(value, accountID, body, settings);
	if (!target || mediaCount) return next;
	if (provider === 'bluesky') {
		if (!next.quote_url) next.link_url = target;
	} else if (NATIVE_URL_SETTING_PROVIDERS.has(provider)) {
		if (!(linkChoice(value, accountID).mode === 'post' && next.poll_options)) next.url = target;
	}
	return next;
}
