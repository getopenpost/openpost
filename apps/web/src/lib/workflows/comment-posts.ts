import type { Publication } from '@openpost/query-catalog';
import { m } from '#lib/paraglide/messages.js';
import { formatDateTime } from '#lib/relative-time.ts';

type Version = NonNullable<Publication['renditions']>[number];

export interface CommentPostOption {
	value: string;
	label: string;
	detail: string;
}

function formatName(outputProfile: string): string {
	switch (outputProfile.split('.').at(-1)) {
		case 'reel':
			return m.preview_format_reel();
		case 'short':
			return m.preview_format_short();
		case 'story':
			return m.preview_format_story();
		case 'video':
			return m.preview_format_video();
		case 'photo':
			return m.preview_format_photo();
		case 'document':
			return m.preview_format_document();
		default:
			return '';
	}
}

function versionLabel(post: Publication, version: Version): string {
	const [output] = version.segments ?? [];
	const text = [
		output?.title,
		output?.body,
		version.title,
		version.body,
		post.title,
		post.source_text
	].find((candidate) => candidate?.trim());
	return (text?.trim() || m.common_untitled_post()).slice(0, 100);
}

/** One account's version of a post, named by its own words, format and date. */
export function commentPostOption(
	post: Publication,
	version: Version,
	timeZone?: string
): CommentPostOption {
	return {
		value: `r:${version.id}`,
		label: versionLabel(post, version),
		detail: [
			formatDateTime(post.actual_run_at || post.scheduled_at || post.created_at, timeZone),
			formatName(version.output_profile)
		]
			.filter(Boolean)
			.join(' · ')
	};
}

/** The versions of one account that can still receive comments. */
export function commentPostOptions(
	posts: readonly Publication[],
	accountId: string,
	timeZone?: string
): CommentPostOption[] {
	return posts.flatMap((post) =>
		(post.renditions ?? [])
			.filter(
				(version) =>
					version.social_account_id === accountId &&
					['published', 'scheduled'].includes(version.status)
			)
			.map((version) => commentPostOption(post, version, timeZone))
	);
}
