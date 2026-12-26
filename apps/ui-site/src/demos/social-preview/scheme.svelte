<script lang="ts">
	import { SocialPreview, createPreviewModel } from '@openpost/social-preview';
	import { Label } from '@openpost/ui/components/label';
	import { Switch } from '@openpost/ui/components/switch';

	let dark = $state(true);

	const model = createPreviewModel({
		platform: 'threads',
		identity: {
			displayName: 'Little Tram Studio',
			handle: 'littletram',
			avatarUrl: '/samples/logo.svg'
		},
		segments: [{ id: 'post', text: 'The kiln is at 1,240 degrees. We are at 24 and complaining.' }]
	});
</script>

<div class="grid w-full max-w-md gap-4">
	<Label class="ms-auto">Dark<Switch bind:checked={dark} /></Label>
	<SocialPreview {model} scheme={dark ? 'dark' : 'light'} />
</div>
