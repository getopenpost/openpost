<script lang="ts">
	import { SocialPreview, createPreviewModel } from '@openpost/social-preview';

	const model = createPreviewModel({
		platform: 'bluesky',
		format: 'thread',
		identity: {
			displayName: 'Little Tram Studio',
			handle: 'littletram.example',
			avatarUrl: '/samples/logo.svg'
		},
		segments: [
			{ id: 'one', text: 'How a print gets its second ink, in three posts.' },
			{ id: 'two', text: 'First we let the green dry overnight. No shortcuts here.' },
			{ id: 'three', text: 'Then the red goes on, and everyone holds their breath.' }
		]
	});
</script>

<div class="w-full max-w-md"><SocialPreview {model} /></div>
