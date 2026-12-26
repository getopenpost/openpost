import {
	accountByID,
	accountOf,
	at,
	chance,
	dayKey,
	daysSince,
	iso,
	logo,
	martaID,
	mediaSummary,
	now,
	pictureByID,
	postID,
	postSpecs,
	workspaceID,
	type Platform,
	type PostSpec,
	type Publication,
	type SampleAccount,
	type Schemas
} from './world.ts';

/** What one post brought on one network, day by day since it went out. */
export interface PostResult {
	spec: PostSpec;
	account: SampleAccount;
	renditionID: string;
	views: number[] | null;
	reactions: number[];
}

export const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** People look at the studio's posts more at the weekend and least on Tuesdays. */
const weekRhythm = [1.32, 0.92, 0.78, 0.9, 1.02, 1.12, 1.4];

/** Spreads a post's total over the days since it went out: most at once, then a long tail. */
function spread(total: number, spec: PostSpec, seed: string): number[] {
	const published = new Date(spec.when);
	const length = daysSince(dayKey(published)) + 1;
	return Array.from({ length }, (_, day) => {
		const date = new Date(published);
		date.setDate(date.getDate() + day);
		const share = day === 0 ? 0.3 : 0.27 * Math.exp(-(day - 1) / 2.4) + 0.012 * Math.exp(-day / 30);
		const today = day === length - 1 ? 0.55 : 1;
		const mood = 0.72 + 0.56 * chance(`${seed}:${day}`);
		return Math.round(total * share * weekRhythm[date.getDay()] * mood * today);
	});
}

export const renditionID = (spec: PostSpec, platform: Platform) => `${postID(spec.id)}-${platform}`;

export const results: PostResult[] = postSpecs
	.filter((spec) => spec.status === 'published' || spec.status === 'failed')
	.flatMap((spec) =>
		spec.on
			.filter((platform) => platform !== spec.refusedBy)
			.map((platform) => {
				const account = accountOf(platform);
				const seed = renditionID(spec, platform);
				const luck = (spec.reach ?? 1) * (0.8 + 0.4 * chance(seed));
				return {
					spec,
					account,
					renditionID: seed,
					views: account.views === null ? null : spread(account.views * luck, spec, seed),
					reactions: spread(account.reactions * luck, spec, `${seed}:reactions`)
				};
			})
	);
export const resultsOf = (id: string) => results.filter(({ spec }) => postID(spec.id) === id);

const statusOf = (spec: PostSpec, platform: Platform) =>
	spec.status !== 'failed' ? spec.status : platform === spec.refusedBy ? 'failed' : 'published';

/** The formats the server would pick for the same text and pictures. */
export function formatFor(platform: Platform, pictureCount: number, segmentCount = 1) {
	if (segmentCount > 1 && ['threads', 'bluesky', 'mastodon'].includes(platform))
		return { profile: 'thread', output_profile: `${platform}.thread` };
	if (pictureCount > 1 && !['bluesky', 'mastodon'].includes(platform))
		return { profile: 'carousel', output_profile: `${platform}.carousel` };
	if (pictureCount === 0) return { profile: 'short_text', output_profile: `${platform}.post` };
	const single: Partial<Record<Platform, string>> = {
		instagram: 'instagram.feed',
		facebook: 'facebook.photo'
	};
	return { profile: 'image_post', output_profile: single[platform] ?? `${platform}.post` };
}

type Settings = Schemas['RenditionResponse']['settings'];

function rendition(spec: PostSpec, platform: Platform): Schemas['RenditionResponse'] {
	const account = accountOf(platform);
	const id = renditionID(spec, platform);
	const media = (spec.pictures ?? []).map(mediaSummary);
	const status = statusOf(spec, platform);
	const live = status === 'published';
	const refused = status === 'failed' && {
		error_kind: 'authentication',
		error_code: 'reauthorization_required',
		error_message: 'Pinterest asked you to sign in again. Reconnect the account, then retry.',
		error_action: 'reconnect'
	};
	const settings: Settings = platform === 'pinterest' ? { board_id: 'cups' } : {};
	const comment = spec.firstComment?.[platform];
	const own = spec.own?.[platform];
	return {
		id,
		publication_id: postID(spec.id),
		social_account_id: account.id,
		platform,
		...formatFor(platform, media.length, 1 + (spec.more?.length ?? 0)),
		account: {
			platform,
			display_name: account.username,
			username: account.username,
			avatar_url: logo
		},
		status,
		title: '',
		body: own ?? spec.body,
		description: '',
		media,
		settings,
		format_locked: false,
		target_key: 'default',
		error_retryable: Boolean(refused),
		...refused,
		...(live && { external_id: id, external_url: `${account.address}/${spec.id}` }),
		segments: [spec.body, ...(spec.more ?? [])].map((body, position) => ({
			id: `${id}-${position}`,
			publication_segment_id: `${postID(spec.id)}-${position}`,
			position,
			title: '',
			description: '',
			body: position === 0 ? (own ?? body) : body,
			...(position === 0 && own && { body_override: own }),
			media: position === 0 ? media : [],
			media_inherited: true,
			settings: position === 0 && comment ? { first_comment: comment } : {},
			status,
			error_retryable: Boolean(refused),
			...refused
		}))
	};
}

function publication(spec: PostSpec): Publication {
	const id = postID(spec.id);
	const media = (spec.pictures ?? []).map(mediaSummary);
	const out = spec.status === 'published' || spec.status === 'failed';
	const views = sum(resultsOf(id).flatMap((result) => result.views ?? []));
	const created =
		spec.status === 'draft' ? spec.when : iso(Math.min(Date.parse(spec.when), +now) - 2.2e8);
	return {
		id,
		workspace_id: workspaceID,
		created_by: martaID,
		creation_source: 'web',
		creation_preset: spec.more ? 'thread' : 'post',
		intent: spec.more ? 'thread' : 'post',
		content_profile: spec.more ? 'thread' : media.length ? 'image_post' : 'short_text',
		title: spec.title,
		source_text: spec.body,
		status: spec.status,
		revision: 1,
		...(spec.status !== 'draft' && { scheduled_at: spec.when }),
		...(out && { actual_run_at: spec.when }),
		...(out && views > 0 && { headline_metric: { kind: 'views' as const, value: views } }),
		created_at: created,
		updated_at: created,
		metadata: {},
		random_delay_inherited: true,
		random_delay_minutes: 0,
		repost_override: { mode: 'inherit' },
		...(spec.review && {
			review_state: spec.review,
			review_id: `${id}-review`,
			review_epoch: 1
		}),
		media,
		segments: [spec.body, ...(spec.more ?? [])].map((body, position) => ({
			id: `${id}-${position}`,
			position,
			title: '',
			description: '',
			body,
			media: position === 0 ? media : [],
			settings: {}
		})),
		renditions: spec.on.map((platform) => rendition(spec, platform))
	};
}

/** Every post of the workspace. Changes people make on the page stay here until it reloads. */
export const publications = new Map<string, Publication>(
	postSpecs.map((spec) => [postID(spec.id), publication(spec)])
);

export const occursAt = (post: Publication) =>
	post.actual_run_at ?? post.scheduled_at ?? post.updated_at;
export const byTime = (left: Publication, right: Publication) =>
	occursAt(left).localeCompare(occursAt(right));

export function postOf(id: string): Publication {
	const post = publications.get(id);
	if (!post) throw new Error(`No sample post ${id}`);
	return post;
}

export function change(id: string, fields: Partial<Publication>): Publication {
	const post = postOf(id);
	const next = {
		...post,
		...fields,
		revision: post.revision + 1,
		updated_at: new Date().toISOString()
	};
	publications.set(id, next);
	return next;
}

type SegmentInput = Schemas['PublicationSegmentInput'];
type RenditionInput = Schemas['RenditionInput'];
type Written = Partial<
	Pick<
		Schemas['PublicationUpdateBody'],
		'title' | 'source_text' | 'segments' | 'renditions' | 'scheduled_at'
	>
> & { clear_schedule?: boolean };

const summaries = (media: Schemas['PublicationMediaInput'][] | null | undefined) =>
	(media ?? []).flatMap(({ media_id }, order) => {
		const picture = pictureByID(media_id);
		return picture ? [mediaSummary(picture, order)] : [];
	});

/** Keeps what the composer saves, the way the server would hand it back. */
export function write(id: string, input: Written): Publication {
	const post = publications.get(id) ?? blank(id);
	publications.set(id, post);
	const segments = input.segments
		? input.segments.map((segment: SegmentInput, position) => ({
				id: segment.id || `${id}-${position}-${post.revision}`,
				position,
				title: segment.title ?? '',
				description: segment.description ?? '',
				body: segment.body ?? '',
				url: segment.url ?? '',
				media: summaries(segment.media),
				settings: segment.settings ?? {}
			}))
		: (post.segments ?? []);
	const renditions = input.renditions
		? input.renditions.flatMap((item: RenditionInput) => {
				const account = accountByID(item.social_account_id);
				if (!account) return [];
				const before = post.renditions?.find((old) => old.social_account_id === account.id);
				const own = `${id}-${account.platform}`;
				const parts = segments.map((segment, position) => {
					const given = item.segments?.[position];
					return {
						id: `${own}-${position}`,
						publication_segment_id: segment.id,
						position,
						title: given?.title_override ?? segment.title,
						description: given?.description_override ?? segment.description,
						body: given?.body_override ?? segment.body,
						...(given?.body_override != null && { body_override: given.body_override }),
						media: given?.media ? summaries(given.media) : segment.media,
						media_inherited: !given?.media,
						settings: given?.settings ?? {},
						status: post.status,
						error_retryable: false
					};
				});
				const format = formatFor(
					account.platform,
					segments[0]?.media?.length ?? 0,
					segments.length
				);
				return [
					{
						id: before?.id ?? own,
						publication_id: id,
						social_account_id: account.id,
						platform: account.platform,
						profile: item.profile || format.profile,
						output_profile: item.output_profile || format.output_profile,
						account: {
							platform: account.platform,
							display_name: account.username,
							username: account.username,
							avatar_url: logo
						},
						status: post.status,
						title: item.title ?? '',
						body: item.body || (parts[0]?.body ?? ''),
						description: item.description ?? '',
						media: parts[0]?.media ?? [],
						settings: item.settings ?? {},
						format_locked: false,
						target_key: 'default',
						error_retryable: false,
						segments: parts
					}
				];
			})
		: post.renditions;
	return change(id, {
		title: input.title ?? post.title,
		source_text: input.source_text ?? segments[0]?.body ?? '',
		segments,
		media: segments[0]?.media ?? [],
		renditions,
		scheduled_at: input.clear_schedule ? undefined : (input.scheduled_at ?? post.scheduled_at)
	});
}

function blank(id: string): Publication {
	return {
		...publication({ id: '', title: '', body: '', on: [], when: at(0, '09:00'), status: 'draft' }),
		id,
		revision: 0,
		created_at: new Date().toISOString()
	};
}
