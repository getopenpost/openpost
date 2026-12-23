<script lang="ts">
	import type { components } from '#lib/api/types.js';
	import type { SocialAccount } from '#lib/api/client.ts';
	import { buildComposerPreview } from '#lib/compose-preview.ts';
	import type { ComposerSettings, ComposerSettingValue } from './compose/modes';
	import ComposerPreview from './composer-preview.svelte';
	import { getPlatformKey, getPlatformName } from '#lib/utils.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { z } from 'zod';
	import { createQuery } from '@tanstack/svelte-query';
	import { capabilityCatalogQueryOptions } from '@openpost/query-catalog';
	import { queryAPI } from '#lib/query/api.ts';
	import { settingLabel } from '#lib/setting-label.ts';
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

	const scalarSchema = z.union([z.string(), z.number(), z.boolean()]);
	const jsonSchema = z.json();
	const catalog = createQuery(() => ({
		...capabilityCatalogQueryOptions(queryAPI),
		enabled: !link
	}));
	function settingRows(
		rendition: components['schemas']['RenditionResponse'],
		values: components['schemas']['RenditionResponse']['settings']
	) {
		const definitions =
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
		return Object.entries(values).flatMap(([key, value]) => {
			// The preview above already shows a text card as the image it becomes.
			if (key.startsWith('text_card')) return [];
			const parsed = jsonSchema.safeParse(value);
			if (!parsed.success || parsed.data == null || parsed.data === '') return [];
			const scalar = scalarSchema.safeParse(parsed.data);
			const definition = definitions.find((item) => item.key === key);
			// Internal records, such as mention spans, mean nothing to a client.
			if (link && !definition && key !== 'first_comment') return [];
			return [
				{
					key,
					label: definition
						? settingLabel(definition)
						: key === 'first_comment'
							? m.publishing_setting_first_comment()
							: key.replaceAll('_', ' '),
					value:
						value === true
							? m.common_yes()
							: value === false
								? m.common_no()
								: scalar.success
									? String(scalar.data)
									: JSON.stringify(parsed.data, null, 2)
				}
			];
		});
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
			{#each rendition.segments?.length ? rendition.segments : [null] as segment, index (segment?.id ?? rendition.id)}
				{@const title = segment?.title?.trim()
					? segment.title
					: rendition.title || publication.title}
				{@const description = segment?.description?.trim()
					? segment.description
					: rendition.description}
				{@const values = { ...rendition.settings, ...segment?.settings }}
				<dl
					class="grid gap-2 text-sm"
					aria-label={(rendition.segments?.length ?? 0) > 1 ? String(index + 1) : undefined}
				>
					{#if title && !only && titledNetworks.has(getPlatformKey(rendition.platform))}<div
							class="grid min-w-0 gap-1"
						>
							<dt class="font-medium">{m.workflows_sample_title()}</dt>
							<dd class="break-words whitespace-pre-wrap">{title}</dd>
						</div>{/if}
					{#if description}<div class="grid min-w-0 gap-1">
							<dt class="font-medium">{m.common_description()}</dt>
							<dd class="break-words whitespace-pre-wrap">{description}</dd>
						</div>{/if}
					{#each settingRows(rendition, values).filter((row) => row.key !== 'first_comment' || index === 0) as row (row.key)}
						<div class="grid min-w-0 gap-1">
							<dt class="font-medium">{row.label}</dt>
							<dd class="break-words whitespace-pre-wrap">{row.value}</dd>
						</div>
					{/each}
				</dl>
			{/each}
		</section>
	{/each}
</div>
