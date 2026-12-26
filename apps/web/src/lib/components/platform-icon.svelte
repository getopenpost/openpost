<script lang="ts">
	import x from '../../../../../assets/logos/x.svg?raw';
	import mastodon from '../../../../../assets/logos/mastodon.svg?raw';
	import pixelfed from '../../../../../assets/logos/pixelfed.svg?raw';
	import peertube from '../../../../../assets/logos/peertube.svg?raw';
	import lemmy from '../../../../../assets/logos/lemmy.svg?raw';
	import piefed from '../../../../../assets/logos/piefed.svg?raw';
	import threads from '../../../../../assets/logos/threads.svg?raw';
	import devnull from '../../../../../assets/logos/devnull.svg?raw';
	import bluesky from '../../../../../assets/logos/bluesky.svg?raw';
	import discord from '../../../../../assets/logos/discord.svg?raw';
	import linkedin from '../../../../../assets/logos/linkedin.svg?raw';
	import instagram from '../../../../../assets/logos/instagram.svg?raw';
	import facebook from '../../../../../assets/logos/facebook.svg?raw';
	import tiktok from '../../../../../assets/logos/tiktok.svg?raw';
	import snapchat from '../../../../../assets/logos/snapchat.svg?raw';
	import pinterest from '../../../../../assets/logos/pinterest.svg?raw';
	import whatsapp from '../../../../../assets/logos/whatsapp-glyph.svg?raw';
	import slack from '../../../../../assets/logos/slack-glyph.svg?raw';
	import telegram from '../../../../../assets/logos/telegram.svg?raw';
	import googlebusiness from '../../../../../assets/logos/googlebusiness.svg?raw';
	import { getPlatformKey } from '#lib/utils.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	interface Props {
		platform: string;
		class?: string;
	}

	let { platform, class: className = '' }: Props = $props();

	const svgs = new Map<string, string>([
		['x', x],
		['mastodon', mastodon],
		['pixelfed', pixelfed],
		['peertube', peertube],
		['lemmy', lemmy],
		['piefed', piefed],
		['threads', threads],
		['devnull', devnull],
		['bluesky', bluesky],
		['discord', discord],
		['linkedin', linkedin],
		['instagram', instagram],
		['facebook', facebook],
		['tiktok', tiktok],
		['snapchat', snapchat],
		['pinterest', pinterest],
		['whatsapp', whatsapp],
		['slack', slack],
		['telegram', telegram],
		['googlebusiness', googlebusiness]
	]);
	const platformKey = $derived(getPlatformKey(platform));

	const svg = $derived(
		svgs.get(platformKey)?.replace('<svg ', `<svg aria-hidden="true" class="${className}" `) ?? ''
	);
</script>

{#if svg}
	<!-- eslint-disable-next-line svelte/no-at-html-tags -->
	{@html svg}
{:else if platformKey !== 'youtube'}
	<ThemeIcon role="plugin" class={className} aria-hidden="true" />
{/if}
