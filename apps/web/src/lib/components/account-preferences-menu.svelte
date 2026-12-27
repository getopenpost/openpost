<script lang="ts">
	import { isHostedEdition } from '#lib/edition.ts';
	import { feedbackLabel, openFeedback } from '#lib/feedback-label.ts';
	import FeedbackIcon from './feedback-icon.svelte';

	import { canInstallApp, installApp } from '#lib/pwa/install.ts';
	import { showToast } from '#lib/toast.ts';
	import { goto } from '$app/navigation';
	import { get } from 'svelte/store';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { m } from '#lib/paraglide/messages.js';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { releases } from '#lib/stores/releases.svelte.ts';

	import { openDocs } from '#lib/docs-links.ts';
	import { FEEDBACK_SHORTCUT, formatShortcut } from '#lib/shortcuts.ts';
	let { onNavigate }: { onNavigate?: () => void } = $props();

	async function handleLogout() {
		const route = `${window.location.pathname}${window.location.search}`;
		onNavigate?.();
		if (
			!(await auth.logout()) ||
			get(auth).user ||
			`${window.location.pathname}${window.location.search}` !== route
		)
			return;
		await goto(resolveAppPath('/login'));
	}
</script>

<DropdownMenu.Label class="grid gap-0.5">
	<span class="truncate">{$auth.user?.display_name}</span>
	<span class="truncate font-normal text-muted-foreground">{$auth.user?.email}</span>
</DropdownMenu.Label>
<DropdownMenu.Separator />
<DropdownMenu.Item
	class="min-h-9 gap-3 [@media(pointer:coarse)]:min-h-11"
	onclick={() => {
		onNavigate?.();
		goto(resolveAppPath('/settings?tab=profile'));
	}}
>
	<ThemeIcon role="settings" class="size-4 text-muted-foreground" />{m.sidebar_profile_settings()}
</DropdownMenu.Item>
<DropdownMenu.Item
	class="min-h-9 gap-3 [@media(pointer:coarse)]:min-h-11"
	onclick={() => {
		onNavigate?.();
		goto(resolveAppPath('/settings?tab=preferences'));
	}}
>
	<ThemeIcon role="controls" class="size-4 text-muted-foreground" />{m.common_preferences()}
</DropdownMenu.Item>
<DropdownMenu.Separator />
<DropdownMenu.Item
	class="min-h-9 gap-3 [@media(pointer:coarse)]:min-h-11"
	onclick={() => {
		onNavigate?.();
		releases.show();
	}}
>
	<ThemeIcon role="launch" class="size-4 text-muted-foreground" />{m.release_whats_new()}
</DropdownMenu.Item>
<DropdownMenu.Item
	class="min-h-9 gap-3 [@media(pointer:coarse)]:min-h-11"
	onclick={() => {
		onNavigate?.();
		openDocs();
	}}
>
	<ThemeIcon role="help" class="size-4 text-muted-foreground" />{m.common_help()}
	<ThemeIcon role="external-link" class="ms-auto size-3.5 text-muted-foreground" />
</DropdownMenu.Item>
{#if !isHostedEdition()}
	<DropdownMenu.Item
		class="min-h-9 flex-nowrap gap-3 [@media(pointer:coarse)]:min-h-11"
		onclick={() => {
			onNavigate?.();
			openFeedback();
		}}
	>
		<FeedbackIcon class="size-4 text-muted-foreground" /><span class="min-w-0 wrap-anywhere"
			>{feedbackLabel()}</span
		>
		<DropdownMenu.Shortcut class="shrink-0 ps-0 pointer-coarse:hidden"
			>{formatShortcut(FEEDBACK_SHORTCUT)}</DropdownMenu.Shortcut
		>
	</DropdownMenu.Item>
{/if}
{#if $canInstallApp}
	<DropdownMenu.Item
		class="min-h-9 gap-3 [@media(pointer:coarse)]:min-h-11"
		onclick={() => {
			onNavigate?.();
			void installApp().catch(() => showToast(m.pwa_install_failed(), 'error'));
		}}
	>
		<ThemeIcon role="download" class="size-4 text-muted-foreground" />{m.pwa_install_action()}
	</DropdownMenu.Item>
{/if}
<DropdownMenu.Separator />
<DropdownMenu.Item class="min-h-9 gap-3 [@media(pointer:coarse)]:min-h-11" onclick={handleLogout}>
	<ThemeIcon role="logout" class="size-4 text-muted-foreground" />{m.common_sign_out()}
</DropdownMenu.Item>
