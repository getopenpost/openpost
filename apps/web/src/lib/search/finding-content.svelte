<!-- What one result shows, in the palette and on the search page. Each kind keeps its own look. -->
<script lang="ts">
	import type { Finding } from '@openpost/query-catalog';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemeIconRole } from '@openpost/ui/themes/index';
	import MediaPreviewImage from '#lib/components/media-preview-image.svelte';
	import { mediaThumbSizeForCSS } from '#lib/media-thumbnail.ts';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import { quoteText } from './findings.ts';
	import { findingFacts } from './labels.ts';
	import Quote from './quote.svelte';

	interface Props {
		finding: Finding;
		timeZone: string;
		/** Two lines of words and larger pictures, for a page. */
		roomy?: boolean;
		/** What a published post did, beside its facts on a phone. */
		result?: string;
	}

	let { finding, timeZone, roomy = false, result = '' }: Props = $props();

	let missing = $state('');
	const picture = $derived(
		finding.media_id &&
			missing !== finding.media_id &&
			(finding.media_type === 'image' || finding.media_type === 'video')
	);
	const icon = $derived.by((): ThemeIconRole => {
		switch (finding.kind) {
			case 'post':
				return 'publications';
			case 'note':
				return 'idea';
			case 'link':
				return 'link';
			default:
				return finding.media_type === 'audio' ? 'audio' : 'file';
		}
	});
	const platforms = $derived(finding.platforms ?? []);
	const person = $derived(finding.kind === 'message' || finding.kind === 'account');
	const facts = $derived(findingFacts(finding, timeZone));
	/** A quote from the middle of something needs its name beside it. */
	const named = $derived(
		finding.kind === 'message'
			? !finding.message?.own
				? finding.title
				: finding.message.type === 'direct'
					? m.search_you_to({ name: finding.title })
					: m.preview_you()
			: (finding.kind === 'link' && (finding.place === 'address' || finding.place === 'tag')) ||
				  (roomy &&
						finding.kind === 'post' &&
						!quoteText(finding).startsWith(finding.title.slice(0, 24)))
				? finding.title
				: ''
	);
	const size = $derived(roomy ? 'size-11' : 'size-8');
</script>

{#if person}
	<span class={['grid shrink-0 place-items-center', size]}>
		<SocialAccountAvatar
			name={finding.title}
			platform={platforms[0] ?? ''}
			avatarUrl={finding.avatar_url}
			handle={finding.message?.handle}
			size={roomy ? 'default' : 'sm'}
		/>
	</span>
{:else if picture && finding.media_id}
	<span
		class={['relative block shrink-0 overflow-hidden rounded-md bg-muted/60', size]}
		aria-hidden="true"
	>
		<MediaPreviewImage
			mediaId={finding.media_id}
			alt=""
			thumbnailSize={mediaThumbSizeForCSS(roomy ? 44 : 32)}
			class="size-full object-cover"
			onMissing={() => (missing = finding.media_id ?? '')}
		/>
		{#if finding.media_type === 'video'}
			<span
				class="absolute inset-0 m-auto grid size-4 place-items-center rounded-full bg-black/60 text-white"
				><ThemeIcon role="video" class="size-2.5!" /></span
			>
		{/if}
	</span>
{:else}
	<span
		class={['grid shrink-0 place-items-center rounded-md bg-muted/60 text-muted-foreground', size]}
		aria-hidden="true"
	>
		<ThemeIcon role={icon} class="size-4" />
	</span>
{/if}

<span class="flex min-w-0 flex-1 flex-col gap-0.5">
	{#if named}
		<span class="flex min-w-0 items-baseline gap-3 text-sm">
			<bdi class="min-w-0 truncate font-medium">{named}</bdi>
			{#if finding.kind === 'message'}
				<span class="ms-auto shrink-0 text-xs font-normal text-muted-foreground tabular-nums"
					>{facts.join(' · ')}</span
				>
			{/if}
		</span>
	{/if}
	<span
		class={[
			'text-ui-start text-sm [overflow-wrap:anywhere]',
			roomy ? 'line-clamp-2' : 'line-clamp-1',
			named ? 'font-normal text-muted-foreground' : 'font-medium'
		]}
		dir="auto"><Quote {finding} /></span
	>
	{#if finding.kind !== 'message'}
		<span class="flex min-w-0 items-center gap-1.5 text-xs font-normal text-muted-foreground">
			{#if finding.kind === 'post' && platforms.length}
				<span
					class="flex shrink-0 items-center gap-1"
					role="img"
					aria-label={platforms.map(getPlatformName).join(', ')}
				>
					{#each platforms.slice(0, 5) as platform (platform)}<PlatformIcon
							{platform}
							class="size-3.5"
						/>{/each}
					{#if platforms.length > 5}<span class="tabular-nums">+{platforms.length - 5}</span>{/if}
				</span>
			{/if}
			<span class="min-w-0 truncate tabular-nums" dir="auto">{facts.join(' · ')}</span>
			{#if result}
				<span class="shrink-0 text-foreground tabular-nums sm:hidden">{result}</span>
			{/if}
		</span>
	{/if}
</span>
