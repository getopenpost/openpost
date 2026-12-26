<!--
	The header every Studio tool entry shares (Image Editor and Video Editor
	starts, Quick trim, Recorder): the logo and tool name, then the tool's own
	controls, the language and a way back to Studio. It renders through
	`editor-header.svelte` so entry pages and open editors look like one family.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import EditorHeader from '#lib/components/editor-header.svelte';
	import LanguageSwitcher from '#lib/components/language-switcher.svelte';
	import Logo from '#lib/components/Logo.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	let {
		tool,
		center,
		utility,
		back
	}: {
		/** The tool's name, shown beside the logo. */
		tool: string;
		/** Optional middle content, such as the Workspace a tool saves to. */
		center?: Snippet;
		/** Tool-specific controls before the language and back link. */
		utility?: Snippet;
		/** Replaces "Back to Studio", for example with Sign in for guests. */
		back?: Snippet;
	} = $props();
</script>

<EditorHeader>
	{#snippet identity()}
		<a
			href={resolveAppPath('/studio')}
			class="flex min-h-9 shrink-0 items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [@media(pointer:coarse)]:min-h-11"
			aria-label={m.nav_studio()}
		>
			<Logo class="h-5 w-auto" decorative />
		</a>
		<span class="h-4 w-px shrink-0 bg-border" aria-hidden="true"></span>
		<span class="truncate text-sm font-semibold text-foreground">{tool}</span>
	{/snippet}
	{#snippet workspaces()}
		{#if center}{@render center()}{/if}
	{/snippet}
	{#snippet actions()}
		{#if utility}{@render utility()}{/if}
		<LanguageSwitcher compact />
		{#if back}
			{@render back()}
		{:else}
			<Button href={resolveAppPath('/studio')} variant="ghost" size="sm" class="text-foreground">
				<ThemeIcon role="chevron-left" class="size-4" />
				<span class="hidden sm:inline">{m.editor_back_to_studio()}</span>
				<span class="sr-only sm:hidden">{m.editor_back_to_studio()}</span>
			</Button>
		{/if}
	{/snippet}
</EditorHeader>
