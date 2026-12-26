<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import * as Panel from '@openpost/ui/components/panel';
	import { Textarea } from '@openpost/ui/components/textarea';

	let open = $state(false);
	let url = $state('');

	function create(event: SubmitEvent) {
		event.preventDefault();
		open = false;
	}
</script>

<Panel.Root bind:open>
	<Panel.Trigger>
		{#snippet child({ props })}<Button {...props}>New link</Button>{/snippet}
	</Panel.Trigger>
	<Panel.Content>
		<form class="contents" onsubmit={create}>
			<Panel.Header title="New link" description="Count who follows it from each post." />
			<Panel.Body>
				<div class="grid gap-2">
					<Label for="link-url">Destination</Label>
					<Input id="link-url" type="url" required placeholder="https://" bind:value={url} />
				</div>
				<div class="grid gap-2">
					<Label for="link-title">Title</Label>
					<Input id="link-title" placeholder="Autumn print sale" />
				</div>
				<div class="grid gap-2">
					<Label for="link-campaign">Campaign</Label>
					<Input id="link-campaign" placeholder="autumn-sale" />
				</div>
				<div class="grid gap-2">
					<Label for="link-note">Note</Label>
					<Textarea id="link-note" rows={3} />
				</div>
			</Panel.Body>
			<Panel.Footer>
				<Button variant="outline" onclick={() => (open = false)}>Cancel</Button>
				<Button type="submit" disabled={!url}>Create link</Button>
			</Panel.Footer>
		</form>
	</Panel.Content>
</Panel.Root>
