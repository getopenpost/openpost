<script lang="ts">
	import { toast } from 'svelte-sonner';
	import { Button } from '@openpost/ui/components/button';

	const move = () =>
		toast.success('Post moved to Friday, 9:00', {
			action: { label: 'Undo', onClick: () => toast('Post moved back') }
		});
</script>

<Button variant="outline" onclick={move}>Move to Friday</Button>
