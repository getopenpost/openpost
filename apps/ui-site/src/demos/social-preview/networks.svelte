<script lang="ts">
	import { SocialPreview, createPreviewModel, platformNames } from '@openpost/social-preview';
	import AppSelect from '@openpost/web/lib/components/app-select.svelte';

	const networks = [
		'instagram',
		'threads',
		'bluesky',
		'linkedin',
		'x',
		'facebook',
		'mastodon'
	] as const;
	let network = $state<string>('instagram');
	const platform = $derived(networks.find((one) => one === network) ?? 'instagram');

	const model = $derived(
		createPreviewModel({
			platform,
			identity: {
				displayName: 'Little Tram Studio',
				handle: 'littletram',
				avatarUrl: '/samples/logo.svg'
			},
			segments: [
				{ id: 'post', text: 'Forty linocuts, one ink. The autumn sale opens Friday at ten.' }
			],
			media: [
				{
					id: 'linocut',
					kind: 'image',
					src: '/samples/linocut.webp',
					alt: 'A linocut of rocks at night',
					aspectRatio: 1200 / 676
				}
			]
		})
	);
</script>

<div class="grid w-full max-w-md gap-4">
	<AppSelect
		bind:value={network}
		ariaLabel="Network"
		options={networks.map((value) => ({ value, label: platformNames[value] }))}
	/>
	<SocialPreview {model} />
</div>
