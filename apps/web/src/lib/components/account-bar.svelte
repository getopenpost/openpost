<script lang="ts">
	import { get } from 'svelte/store';
	import { goto } from '$app/navigation';
	import type { Snippet } from 'svelte';
	import { resolveAppPath } from '#lib/app-path.ts';
	import LanguageSwitcher from '#lib/components/language-switcher.svelte';
	import Logo from '#lib/components/Logo.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { auth } from '#lib/stores/auth.ts';
	import { Button } from '@openpost/ui/components/button';

	let { actions }: { actions?: Snippet } = $props();
	let signingOut = $state(false);

	async function signOut() {
		signingOut = true;
		const loggedOut = await auth.logout();
		signingOut = false;
		if (loggedOut && !get(auth).user) await goto(resolveAppPath('/login'));
	}
</script>

<!-- The frame of pages a signed-in person can use before their workspace has a plan. -->
<header class="pt-[env(safe-area-inset-top)]">
	<div class="mx-auto flex min-h-16 w-full max-w-5xl items-center gap-1 px-4 sm:px-6">
		<!-- The name gives way on the narrowest phones so the buttons stay on screen. -->
		<span class="me-auto min-w-0 max-[22.5rem]:[&_span]:sr-only"
			><Logo width={132} height={30} showText /></span
		>
		{#if $auth.user}
			<bdi class="me-2 hidden min-w-0 truncate text-sm text-muted-foreground md:block"
				>{$auth.user.email}</bdi
			>
			{@render actions?.()}
			<Button
				variant="ghost"
				size="sm"
				class="[@media(pointer:coarse)]:h-11"
				disabled={signingOut}
				onclick={() => void signOut()}>{m.common_sign_out()}</Button
			>
		{/if}
		<LanguageSwitcher compact />
	</div>
</header>
