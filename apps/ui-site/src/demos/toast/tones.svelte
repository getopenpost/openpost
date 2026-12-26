<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { Button } from '@openpost/ui/components/button';

	const wait = () => new Promise((done) => setTimeout(done, 1600));
</script>

<Button variant="outline" onclick={() => toast.success('Draft saved')}>Success</Button>
<Button variant="outline" onclick={() => toast.info('Replies are turned off')}>Info</Button>
<Button
	variant="outline"
	onclick={() => toast.warning('Bluesky needs to be connected again', { duration: Infinity })}
	>Warning</Button
>
<Button
	variant="outline"
	onclick={() =>
		toast.error('LinkedIn refused the post', {
			description: 'The video is longer than 10 minutes.',
			duration: Infinity
		})}>Error</Button
>
<Button
	variant="outline"
	onclick={() =>
		toast.promise(wait, {
			loading: 'Exporting posts',
			success: 'Export ready',
			error: 'Export failed'
		})}>Progress</Button
>
