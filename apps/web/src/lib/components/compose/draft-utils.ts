import type { MentionMetadata } from '@openpost/platform-text/mentions';
import type { LinkDraft } from './links';
import type { SharedPoll } from './polls';
import type { ComposerTrackedLink } from './tracked-links';
export interface PostItem {
	mentions?: MentionMetadata;
	poll?: SharedPoll;
	link?: LinkDraft;
	trackedLinks?: ComposerTrackedLink[];
	id?: string;
	key: string;
	content: string;
	mediaIds: string[];
}

export interface VariantPost {
	mentions?: MentionMetadata;
	content: string;
	mediaIds: string[];
	contentInherited?: boolean;
	mediaInherited?: boolean;
}

export type ThreadVariantMap = Record<string, Record<string, VariantPost>>;

export function generatePostKey(): string {
	return Math.random().toString(36).substring(2, 10);
}

export function makeEmptyPost(): PostItem {
	return { key: generatePostKey(), content: '', mediaIds: [] };
}

export function getDraftSnapshot(posts: PostItem[]): string {
	return JSON.stringify(
		posts.map((p) => ({
			content: p.content,
			mentions: p.mentions,
			mediaIds: p.mediaIds,
			poll: p.poll,
			link: p.link,
			trackedLinks: p.trackedLinks
		}))
	);
}

export function hasAnyContent(posts: PostItem[]): boolean {
	return posts.some((p) => p.content.trim().length > 0 || p.mediaIds.length > 0 || Boolean(p.poll));
}

export function arraysEqual(left: string[], right: string[]): boolean {
	if (left.length !== right.length) return false;
	return left.every((value, index) => value === right[index]);
}
export function makeVariantRecord(sourcePosts: PostItem[]): Record<string, VariantPost> {
	return Object.fromEntries(
		sourcePosts.map((post) => [
			post.key,
			{
				content: post.content,
				mentions: post.mentions,
				mediaIds: [...post.mediaIds],
				contentInherited: true,
				mediaInherited: true
			}
		])
	);
}
export function normalizeVariantRecord(
	record: Record<string, VariantPost> | undefined,
	sourcePosts: PostItem[]
): Record<string, VariantPost> {
	return Object.fromEntries(
		sourcePosts.map((post) => {
			const value = record?.[post.key];
			return [
				post.key,
				{
					content: value?.content ?? post.content,
					mentions: value?.contentInherited ? post.mentions : value?.mentions,
					mediaIds: value?.mediaIds ? [...value.mediaIds] : [...post.mediaIds],
					contentInherited: value?.contentInherited ?? false,
					mediaInherited: value?.mediaInherited ?? false
				}
			];
		})
	);
}
export function variantPostEquals(
	left: VariantPost | undefined,
	right: VariantPost,
	fallback: PostItem
): boolean {
	return (
		(left?.content ?? fallback.content) === right.content &&
		JSON.stringify(left?.mentions ?? fallback.mentions) === JSON.stringify(right.mentions) &&
		arraysEqual(left?.mediaIds ?? fallback.mediaIds, right.mediaIds) &&
		(left?.contentInherited ?? false) === (right.contentInherited ?? false) &&
		(left?.mediaInherited ?? false) === (right.mediaInherited ?? false)
	);
}

export function variantRecordEquals(
	left: Record<string, VariantPost> | undefined,
	right: Record<string, VariantPost>,
	sourcePosts: PostItem[]
): boolean {
	if (Object.keys(left ?? {}).length !== Object.keys(right).length) return false;
	return sourcePosts.every((post) => variantPostEquals(left?.[post.key], right[post.key], post));
}
