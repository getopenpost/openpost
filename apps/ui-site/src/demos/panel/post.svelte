<script lang="ts">
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import * as Panel from '@openpost/ui/components/panel';
	import Copy from '@lucide/svelte/icons/copy';

	const results = [
		{ account: 'Bluesky', state: 'Published', tone: 'success' },
		{ account: 'Instagram', state: 'Published', tone: 'success' },
		{ account: 'LinkedIn', state: 'Failed', tone: 'destructive' }
	] as const;
</script>

<Panel.Root>
	<Panel.Trigger>
		{#snippet child({ props })}<Button {...props} variant="outline">Open post</Button>{/snippet}
	</Panel.Trigger>
	<Panel.Content size="sm">
		<Panel.Header title="Print sale opens Friday" description="Today, 9:00">
			{#snippet actions()}
				<Button variant="ghost" size="icon-sm" aria-label="Duplicate"><Copy /></Button>
			{/snippet}
		</Panel.Header>
		<Panel.Body>
			<p class="text-sm/relaxed">
				Forty prints, two inks and one very tired machine. Doors open at ten.
			</p>
			<ul class="divide-y divide-border border-t border-border text-sm">
				{#each results as { account, state, tone } (account)}
					<li class="flex items-center justify-between py-3">
						{account}<Badge {tone}>{state}</Badge>
					</li>
				{/each}
			</ul>
		</Panel.Body>
		<Panel.Footer><Button>Retry LinkedIn</Button></Panel.Footer>
	</Panel.Content>
</Panel.Root>
