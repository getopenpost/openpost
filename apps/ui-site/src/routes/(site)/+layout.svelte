<script lang="ts">
	import { onMount, untrack, type Snippet } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { ModeWatcher, setMode } from 'mode-watcher';
	import { toast } from 'svelte-sonner';
	import { goto } from '$app/navigation';
	import '@openpost/web/routes/layout.css';
	import '#lib/site/site.css';
	import { Button } from '@openpost/ui/components/button';
	import * as Panel from '@openpost/ui/components/panel';
	import * as Sidebar from '@openpost/ui/components/sidebar';
	import * as Tooltip from '@openpost/ui/components/tooltip';
	import { Toaster } from '@openpost/ui/components/sonner';
	import { createWebThemeRuntime } from '@openpost/web/lib/themes/bundled-fonts.ts';
	import Moon from '@lucide/svelte/icons/moon';
	import Palette from '@lucide/svelte/icons/palette';
	import PanelLeft from '@lucide/svelte/icons/panel-left';
	import PanelRight from '@lucide/svelte/icons/panel-right';
	import Sun from '@lucide/svelte/icons/sun';
	import Logo from '#lib/site/logo.svelte';
	import Navigation from '#lib/site/navigation.svelte';
	import { toolbar } from '#lib/site/toolbar.svelte.ts';
	import { panel } from '#lib/theme-panel/panel.svelte.ts';
	import ThemePanel from '#lib/theme-panel/theme-panel.svelte';
	import { draft } from '#lib/theme/draft.svelte.ts';
	import { readHash } from '#lib/theme/links.ts';
	import { rememberStart } from '#lib/theme/start.ts';
	import { worn } from '#lib/theme/worn.svelte.ts';

	let { children }: { children: Snippet } = $props();
	let restored = $state(false);
	// The sidebar writes this cookie itself and leaves reading it to the page.
	let sidebarOpen = $state(!document.cookie.includes('sidebar:state=false'));
	/** The panel stands beside the page when there is room, and in a drawer when there is not. */
	const beside = new MediaQuery('(width >= 72rem)', true);
	const runtime = createWebThemeRuntime();

	onMount(() => {
		draft.restore();
		restored = true;
		void openSent();
		panel.open = beside.current;
	});

	/** A theme in the address. It leaves the address once read, so a reload keeps later changes. */
	async function openSent() {
		if (!location.hash.includes('theme=')) return;
		const sent = location.hash;
		void goto(location.pathname, { replace: true, shallow: true });
		try {
			const read = await readHash(sent);
			if (read) draft.open(read.file, read.home);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : 'This link has no theme in it.');
		}
	}

	$effect(() => {
		if (!restored) return;
		const { scheme } = worn;
		const resolved = worn.resolved(scheme);
		void runtime.apply(resolved, document.documentElement).then((applied) => {
			if (applied) rememberStart(document.documentElement, scheme);
		});
	});

	$effect(() => {
		if (!restored) return;
		void draft.all;
		void draft.key;
		const save = () => {
			clearTimeout(timer);
			window.removeEventListener('pagehide', save);
			untrack(() => draft.keep());
		};
		const timer = setTimeout(save, 250);
		window.addEventListener('pagehide', save);
		return () => {
			clearTimeout(timer);
			window.removeEventListener('pagehide', save);
		};
	});

	function shortcuts(event: KeyboardEvent) {
		if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return;
		// A text box undoes its own typing.
		if (
			event.target instanceof Element &&
			event.target.closest('input:not([type=range]), textarea, [contenteditable=true]')
		)
			return;
		event.preventDefault();
		if (event.shiftKey) draft.redo();
		else draft.undo();
	}
</script>

<svelte:window onkeydown={shortcuts} />
<ModeWatcher disableHeadScriptInjection />
<Toaster position="bottom-center" />

<Tooltip.Provider>
	<a
		href="#main-content"
		class="sr-only focus:not-sr-only focus:fixed focus:start-2 focus:top-2 focus:z-50 focus:rounded-md focus:bg-background focus:p-3 focus:ring-2 focus:ring-ring"
	>
		Skip to content
	</a>
	<Sidebar.Provider bind:open={sidebarOpen} class="bg-background text-foreground">
		<Sidebar.Root>
			<div class="flex h-14 shrink-0 items-center px-4"><Logo /></div>
			<Navigation />
		</Sidebar.Root>

		<div class="flex min-w-0 flex-1 flex-col">
			<header
				class="@container flex h-14 shrink-0 items-center gap-1 border-b border-border px-[min(0.75rem,4%)]"
			>
				<Sidebar.Trigger size="icon"><PanelLeft /></Sidebar.Trigger>
				{@render toolbar.controls?.()}
				<div class="ms-auto flex shrink-0 items-center gap-1">
					<Button
						variant="ghost"
						size="icon"
						aria-label={worn.scheme === 'dark' ? 'Use light mode' : 'Use dark mode'}
						disabled={worn.theme.supportedSchemes.length < 2}
						onclick={() => setMode(worn.scheme === 'dark' ? 'light' : 'dark')}
					>
						{#if worn.scheme === 'dark'}<Sun />{:else}<Moon />{/if}
					</Button>
					<Button
						variant={beside.current ? 'ghost' : 'outline'}
						size={beside.current ? 'icon' : 'default'}
						aria-label={beside.current ? 'Toggle theme panel' : 'Theme'}
						class={beside.current ? undefined : '@max-[16rem]:w-11 @max-[16rem]:px-0'}
						aria-expanded={panel.open}
						aria-controls="theme-panel"
						onclick={() => (panel.open = !panel.open)}
					>
						{#if beside.current}
							<PanelRight />
						{:else}
							<Palette /><span class="@max-[16rem]:hidden">Theme</span>
						{/if}
					</Button>
				</div>
			</header>
			<main
				class="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain"
				id="main-content"
				tabindex="-1"
			>
				{@render children()}
			</main>
		</div>

		{#if beside.current && panel.open}
			<aside
				id="theme-panel"
				aria-label="Theme"
				class="flex w-84 max-w-[32vw] shrink-0 flex-col border-s border-border bg-card"
			>
				<ThemePanel />
			</aside>
		{/if}
	</Sidebar.Provider>

	{#if !beside.current}
		<Panel.Root bind:open={panel.open}>
			<Panel.Content size="sm" id="theme-panel" class="p-0" aria-label="Theme">
				<ThemePanel />
			</Panel.Content>
		</Panel.Root>
	{/if}
</Tooltip.Provider>
