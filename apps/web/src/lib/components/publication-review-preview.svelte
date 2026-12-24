<script lang="ts">
	import type { components } from '#lib/api/types.js';
	import type { SocialAccount } from '#lib/api/client.ts';
	import { buildComposerPreview } from '#lib/compose-preview.ts';
	import type { ComposerSettings, ComposerSettingValue } from './compose/modes';
	import ComposerPreview from './composer-preview.svelte';
	import InlineNotice from './inline-notice.svelte';
	import { getPlatformKey, getPlatformName } from '#lib/utils.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { z } from 'zod';
	import { createQuery } from '@tanstack/svelte-query';
	import { capabilityCatalogQueryOptions } from '@openpost/query-catalog';
	import { queryAPI } from '#lib/query/api.ts';
	import { settingSummary, type SettingRow } from '#lib/setting-summary.ts';
	let {
		publication,
		accounts,
		only = '',
		time: createdAtLabel,
		link
	}: {
		publication: components['schemas']['PublicationResponse'];
		accounts: SocialAccount[];
		/** Shows one rendition, for pages that name the account and time themselves. */
		only?: string;
		/** Printed where the network prints its timestamp. */
		time?: string;
		/** What a review link supplies, so its holder needs no signed-in read. */
		link?: Pick<components['schemas']['ReviewLinkItem'], 'media' | 'outputs'>;
	} = $props();
	const renditions = $derived(
		(publication.renditions ?? []).filter((rendition) => !only || rendition.id === only)
	);
	/** Networks that print a title. Elsewhere it only names the post inside OpenPost. */
	const titledNetworks = new Set(['youtube', 'peertube', 'pinterest', 'lemmy', 'piefed', 'reddit']);

	const catalog = createQuery(() => ({
		...capabilityCatalogQueryOptions(queryAPI),
		enabled: !link
	}));
	type Rendition = components['schemas']['RenditionResponse'];
	function summary(rendition: Rendition, values: Rendition['settings']): SettingRow[] {
		const known: components['schemas']['SettingDefinition'][] =
			(link
				? link.outputs?.find(
						(item) =>
							item.platform === rendition.platform &&
							item.output_profile === rendition.output_profile
					)
				: catalog.data?.capabilities?.find(
						(item) =>
							item.provider === rendition.platform &&
							item.output_profile === rendition.output_profile
					)
			)?.settings ?? [];
		return settingSummary(known, values);
	}
	/** What the preview cannot draw: the post's own choices, then what one part of a thread adds. */
	function details(rendition: Rendition): Array<{ part?: string; rows: SettingRow[] }> {
		const segments = rendition.segments ?? [];
		const thread = segments.length > 1;
		const title = segments[0]?.title?.trim() || rendition.title || publication.title;
		const description = segments[0]?.description?.trim() || rendition.description;
		const titled = !only && titledNetworks.has(getPlatformKey(rendition.platform));
		const shared = [
			{ key: 'post_title', label: m.workflows_sample_title(), value: titled ? title : '' },
			{ key: 'post_description', label: m.common_description(), value: description },
			...summary(
				rendition,
				thread ? rendition.settings : { ...rendition.settings, ...segments[0]?.settings }
			).filter((row) => ![title, description].includes(row.value))
		].filter((row) => row.value);
		const parts = thread
			? segments.map((segment, index) => ({
					part: m.compose_thread_post({ number: index + 1 }),
					rows: [
						{
							key: 'post_description',
							label: m.common_description(),
							value: index > 0 ? (segment.description?.trim() ?? '') : ''
						},
						...summary(rendition, { ...segment.settings }).filter(
							(row) => row.key !== 'first_comment' || index === 0
						)
					].filter((row) => row.value)
				}))
			: [];
		return [{ rows: shared }, ...parts].filter((group) => group.rows.length > 0);
	}
	const valueSchema = z.union([
		z.null(),
		z.string(),
		z.number(),
		z.boolean(),
		z.array(z.string()),
		z.array(z.number()),
		z.array(z.boolean())
	]);
	function settings(
		value: components['schemas']['RenditionResponse']['settings'] | null | undefined
	): ComposerSettings {
		const entries: Array<[string, ComposerSettingValue]> = [];
		for (const [key, item] of Object.entries(value ?? {})) {
			const parsed = valueSchema.safeParse(item);
			if (parsed.success) entries.push([key, parsed.data]);
		}
		return Object.fromEntries(entries);
	}
	// Members who cannot list the workspace's accounts, such as a review-only client,
	// still see the destination from the identity stored with the rendition.
	function identityAccount(
		identity: components['schemas']['RenditionResponse']['account']
	):
		| Pick<SocialAccount, 'platform' | 'account_username' | 'slug' | 'account_avatar_url'>
		| undefined {
		if (!identity) return undefined;
		return {
			platform: identity.platform,
			account_username: identity.username || identity.display_name.replace(/^@/u, ''),
			slug: '',
			account_avatar_url: identity.avatar_url ?? ''
		};
	}
	function scheduledTime(value: string) {
		return new Intl.DateTimeFormat(getLocaleTag(), {
			weekday: 'short',
			day: 'numeric',
			month: 'short',
			year: 'numeric',
			hour: 'numeric',
			minute: '2-digit',
			timeZoneName: 'short'
		}).format(new Date(value));
	}
</script>

<div class="grid min-w-0 gap-5">
	{#each renditions as rendition (rendition.id)}
		{@const listed = accounts.find((item) => item.id === rendition.social_account_id)}
		{@const account = listed ?? identityAccount(rendition.account)}
		<section class="grid min-w-0 gap-2">
			{#if !only}
				<h3 class="text-sm font-semibold">
					{listed?.alias ||
						listed?.account_username ||
						rendition.account?.display_name ||
						rendition.social_account_id} · {getPlatformName(rendition.platform)}
				</h3>
			{/if}
			{#if !only && rendition.status !== 'published'}
				<p class="text-xs text-muted-foreground">
					{rendition.schedule_override || publication.scheduled_at
						? scheduledTime(rendition.schedule_override || publication.scheduled_at!)
						: m.review_timing_later()}
				</p>
			{/if}
			{#if account}
				<ComposerPreview
					guest={Boolean(link)}
					model={buildComposerPreview({
						account,
						mode: (rendition.segments?.length ?? 0) > 1 ? 'thread' : 'post',
						outputProfile: rendition.output_profile,
						createdAtLabel,
						mediaURL: link && ((id) => link.media?.[id] ?? ''),
						title: !titledNetworks.has(getPlatformKey(rendition.platform))
							? undefined
							: rendition.segments?.[0]?.title?.trim()
								? rendition.segments[0].title
								: rendition.title || publication.title,
						subtitle: rendition.segments?.[0]?.description?.trim()
							? rendition.segments[0].description
							: rendition.description,
						destinationSettings: settings(rendition.settings),
						segments: (rendition.segments ?? []).map((segment) => ({
							id: segment.id,
							text: segment.body,
							url: segment.url,
							settings: settings(segment.settings),
							media: (segment.output_media ?? segment.media ?? []).map((media) => ({
								id: media.id,
								mimeType: media.mime_type,
								altText: media.alt_text,
								aspectRatio: media.height ? media.width / media.height : undefined,
								settings: settings(media.settings ?? {})
							}))
						}))
					})}
				/>
			{:else}
				<p class="whitespace-pre-wrap">{rendition.body}</p>
				<p class="text-sm text-destructive">{m.review_account_missing()}</p>
			{/if}
			{#each details(rendition) as group (group.part)}
				<div class="grid min-w-0 gap-2 pt-1 text-sm">
					{#if group.part}<p class="font-medium">{group.part}</p>{/if}
					<dl class="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-4 gap-y-2">
						{#each group.rows as row (row.key)}
							<div class="col-span-2 grid grid-cols-subgrid">
								<dt class="text-muted-foreground">{row.label}</dt>
								<dd class="wrap-anywhere whitespace-pre-wrap" dir="auto">{row.value}</dd>
							</div>
						{/each}
					</dl>
				</div>
			{/each}
		</section>
	{/each}
	{#if catalog.isError && !catalog.data}
		<InlineNotice tone="error" size="compact" message={m.settings_panel_load_failed()} />
	{/if}
</div>
