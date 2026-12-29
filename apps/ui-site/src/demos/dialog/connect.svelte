<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Input } from '@openpost/ui/components/input';
	import { Label } from '@openpost/ui/components/label';
	import ConnectStage from '@openpost/web/lib/components/connect-stage.svelte';

	let open = $state(false);
	let busy = $state(false);
	let handle = $state('');
	let password = $state('');
	const filled = $derived((handle ? 0.5 : 0) + (password ? 0.5 : 0));

	function connect(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
	}

	$effect(() => {
		if (!open) {
			busy = false;
			password = '';
			return;
		}
		if (!busy) return;
		const timer = setTimeout(() => (open = false), 1800);
		return () => clearTimeout(timer);
	});
</script>

<Dialog.Root bind:open>
	<Dialog.Trigger>
		{#snippet child({ props })}
			<Button {...props} variant="outline">Connect Bluesky</Button>
		{/snippet}
	</Dialog.Trigger>
	<Dialog.Content class="sm:max-w-md">
		<!-- Draws a Dialog.Stage: the line fills as the form does. -->
		<ConnectStage platform="bluesky" progress={filled} {busy} />
		<Dialog.Header>
			<Dialog.Title>Connect Bluesky</Dialog.Title>
			<Dialog.Description>Try a sample handle and password. Nothing is sent.</Dialog.Description>
		</Dialog.Header>
		<form class="grid gap-4" onsubmit={connect}>
			<div class="grid gap-2">
				<Label for="bluesky-handle">Handle</Label>
				<Input id="bluesky-handle" placeholder="littletram.example" bind:value={handle} />
			</div>
			<div class="grid gap-2">
				<Label for="bluesky-password">App password</Label>
				<Input
					id="bluesky-password"
					type="password"
					autocomplete="off"
					placeholder="xxxx-xxxx-xxxx-xxxx"
					bind:value={password}
				/>
			</div>
			<Dialog.Footer>
				<Button type="submit" disabled={filled < 1 || busy}>Connect</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
