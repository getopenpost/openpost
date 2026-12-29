<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { resolve } from '$app/paths';
	import { Button } from '@openpost/ui/components/button';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import StandaloneShell from '#lib/components/standalone-shell.svelte';
	import { m } from '#lib/paraglide/messages.js';
</script>

<svelte:head>
	<title>{appBranding.title(m.auth_account_deleted_title())}</title>
</svelte:head>

{#snippet successIcon()}
	<ProtectedIcon icon="success" class="size-6 text-success-foreground" />
{/snippet}

<StandaloneShell
	title={m.auth_account_deleted_heading()}
	description={m.auth_account_deleted_description()}
	icon={successIcon}
>
	<Button variant="focal" multiline class="w-full" href={resolve('/')}>
		{m.auth_account_deleted_home()}
	</Button>
</StandaloneShell>
