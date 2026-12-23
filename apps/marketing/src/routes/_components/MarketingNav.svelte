<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import {
		ArrowRight,
		BookOpen,
		BriefcaseBusiness,
		CircleHelp,
		FileText,
		Scale,
		History,
		Mail,
		Menu,
		Moon,
		ShieldCheck,
		Sun,
		Users,
		X
	} from '@lucide/svelte';
	import Clapperboard from '@lucide/svelte/icons/clapperboard';
	import Images from '@lucide/svelte/icons/images';
	import { mode, toggleMode } from 'mode-watcher';
	import PlatformGlyph from './PlatformGlyph.svelte';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as NavigationMenu from '@openpost/ui/components/navigation-menu';
	import ThemeImage from './ThemeImage.svelte';
	import GitHubStarPill from './GitHubStarPill.svelte';
	import {
		appUrl,
		discordCommunityUrl,
		docsUrl,
		managedSignupUrl,
		marketingNavigation,
		platforms
	} from '../_marketing';

	type NavigationItem = { label: string; href: string };
	type ResourceGroup = { label: string; items: readonly NavigationItem[] };

	const resourceIcons = new Map([
		[docsUrl, BookOpen],
		['/guides', FileText],
		['/comparisons', Scale],
		['/faq', CircleHelp],
		['/changelog', History],
		['/agencies', BriefcaseBusiness],
		['/contact', Mail],
		['/about', Users],
		['/security', ShieldCheck]
	]);

	const resourceDescriptions = new Map([
		[docsUrl, 'Set up and publish your first post.'],
		['/guides', 'How-tos for each network.'],
		['/comparisons', 'OpenPost next to other tools.'],
		['/faq', 'Plans, trials and self-hosting.'],
		['/changelog', 'What shipped, release by release.'],
		['/agencies', 'Client workspaces and approvals.'],
		['/contact', 'Ask a question or get help.'],
		['/about', 'Who builds OpenPost and why.'],
		['/security', 'How we protect accounts and data.']
	]);

	let mobileOpen = $state(false);
	let mobileTrigger = $state<HTMLButtonElement | null>(null);
	let header = $state<HTMLElement | null>(null);
	let hydrated = $state(false);
	let scrollY = $state(0);
	onMount(() => {
		hydrated = true;
		// app.html keeps a tap that came before the scripts did.
		if (document.documentElement.dataset.menu === 'asked') mobileOpen = true;
		delete document.documentElement.dataset.menu;
		document.documentElement.dispatchEvent(new Event('openpost:started'));
	});

	// Lock the page behind the open sheet.
	$effect(() => {
		if (!mobileOpen || !mobileTrigger) return;
		const observer = new ResizeObserver(([entry]) => {
			if (entry.contentRect.width === 0) mobileOpen = false;
		});
		observer.observe(mobileTrigger);

		const root = document.documentElement;
		const previous = root.style.overflow;
		root.style.overflow = 'hidden';
		return () => {
			observer.disconnect();
			root.style.overflow = previous;
		};
	});

	const currentPath = $derived(page.url.pathname);
	const primaryNavItems = marketingNavigation.primary;
	const resourceGroups: readonly ResourceGroup[] = marketingNavigation.resourceGroups;
	const navigationResourceItems = resourceGroups.flatMap((group) => group.items);

	function isActive(href: string): boolean {
		if (href.startsWith('http')) return false;
		if (href === '/#product') return currentPath === '/';
		return currentPath === href || currentPath.startsWith(`${href}/`);
	}

	function resourcesActive(): boolean {
		return navigationResourceItems.some((item) => isActive(item.href));
	}

	function closeMobile(returnFocus = true) {
		mobileOpen = false;
		if (returnFocus) mobileTrigger?.focus();
	}

	/** Keeps Tab inside the bar and the open sheet. */
	function trapFocus(event: KeyboardEvent) {
		if (!mobileOpen || event.key !== 'Tab' || !header) return;
		const focusable = [
			...header.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')
		].filter((element) => element.getClientRects().length > 0);
		const first = focusable[0];
		const last = focusable.at(-1);
		if (!first || !last) return;
		const active = document.activeElement;
		if (event.shiftKey && (active === first || !header.contains(active))) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && (active === last || !header.contains(active))) {
			event.preventDefault();
			first.focus();
		}
	}

	/** Opens and closes the mobile sheet with a short fade and drop; reduced motion keeps the fade. */
	function menuTransition(_node: Element) {
		const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
		return {
			duration: 200,
			easing: (t: number) => 1 - Math.pow(1 - t, 3),
			css: (t: number) =>
				still ? `opacity: ${t}` : `opacity: ${t}; transform: translateY(${(1 - t) * -6}px)`
		};
	}

	function navigationHref(href: string) {
		// SAFETY: Navigation links come from maintained marketing route literals or external URLs.
		return { href: href.startsWith('/') ? resolve(href as '/') : href };
	}

	// Menus wait for the app to start. That moment is too short to show as a disabled state.
	const waitingClass = 'disabled:bg-action-quiet disabled:text-action-quiet-foreground';
	const triggerClass =
		'disabled:opacity-100 focus-ring h-10 min-h-10 rounded-md px-3 text-sm font-medium text-muted-foreground hover:bg-muted/70 hover:text-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground data-open:bg-muted data-open:text-foreground';
</script>

<svelte:window
	bind:scrollY
	onkeydown={(event) => {
		if (!mobileOpen || event.defaultPrevented) return;
		if (event.key === 'Tab') return trapFocus(event);
		if (event.key !== 'Escape') return;
		event.preventDefault();
		closeMobile();
	}}
/>

<header
	bind:this={header}
	class="marketing-nav sticky top-0 z-40"
	data-solid={scrollY > 4 || mobileOpen ? '' : undefined}
>
	<div class="marketing-shell flex h-16 items-center gap-2">
		<a
			class="focus-ring inline-flex min-h-11 shrink-0 items-center gap-2 rounded-md"
			href={resolve('/')}
			aria-label="OpenPost home"
		>
			<ThemeImage
				lightSrc="/assets/brand/logo.svg"
				darkSrc="/assets/brand/logo-dark.svg"
				alt=""
				width={28}
				height={28}
				loading="eager"
				class="shrink-0"
			/>
			<span
				class="hidden font-brand text-[15px] leading-none font-semibold tracking-[-0.02em] min-[360px]:inline"
				>OpenPost</span
			>
		</a>
		<GitHubStarPill class="@max-[40rem]/header:hidden" />

		<NavigationMenu.Root
			viewport={false}
			class="hidden flex-none @5xl/header:flex @min-[68rem]/header:ms-6"
			aria-label="Primary navigation"
		>
			<NavigationMenu.List class="gap-0.5">
				{#each primaryNavItems as item (item.href)}
					{#if item.href === '/platforms'}
						<NavigationMenu.Item>
							<NavigationMenu.Trigger
								disabled={!hydrated}
								aria-current={isActive(item.href) ? 'page' : undefined}
								class={triggerClass}
							>
								{item.label}
							</NavigationMenu.Trigger>
							<NavigationMenu.Content class="platform-menu p-0">
								<div class="flex items-center justify-between gap-5 border-b px-5 py-4">
									<div>
										<p class="text-sm font-semibold text-foreground">Publishing destinations</p>
										<p class="mt-0.5 text-[13px] text-muted-foreground">
											Formats, setup needs, limits, and live-test notes.
										</p>
									</div>
									<NavigationMenu.Link
										href="/platforms"
										active={isActive('/platforms')}
										class="focus-ring min-h-10 shrink-0 gap-1.5 rounded-md px-3 text-sm font-semibold text-foreground"
									>
										View all networks
										<ArrowRight class="size-3.5" aria-hidden="true" />
									</NavigationMenu.Link>
								</div>

								<ul class="grid grid-cols-2 gap-x-2 gap-y-0.5 p-2">
									{#each platforms as platform (platform.slug)}
										<li>
											<NavigationMenu.Link
												href={`/platforms/${platform.slug}`}
												active={isActive(`/platforms/${platform.slug}`)}
												aria-current={isActive(`/platforms/${platform.slug}`) ? 'page' : undefined}
												class="focus-ring min-h-13 w-full gap-3 rounded-lg px-3 py-2"
											>
												<span
													class="flex size-9 shrink-0 items-center justify-center rounded-md border bg-background text-foreground"
												>
													<PlatformGlyph platform={platform.slug} class="size-[18px]" />
												</span>
												<span class="min-w-0 flex-1">
													<span class="block text-sm font-semibold text-foreground"
														>{platform.name}</span
													>
													<span class="block truncate text-[13px] text-muted-foreground"
														>{platform.tag}</span
													>
												</span>
											</NavigationMenu.Link>
										</li>
									{/each}
								</ul>
							</NavigationMenu.Content>
						</NavigationMenu.Item>
					{:else if item.href === '/tools'}
						<NavigationMenu.Item>
							<NavigationMenu.Trigger
								disabled={!hydrated}
								aria-current={isActive(item.href) ? 'page' : undefined}
								class={triggerClass}
							>
								{item.label}
							</NavigationMenu.Trigger>
							<NavigationMenu.Content class="tool-menu p-3">
								<div class="grid grid-cols-2 gap-3">
									{#each [{ href: '/tools/social-media-video-editor', name: 'Video Editor', description: 'Cut, caption, record, and export for social video.', image: 'video-editor', Icon: Clapperboard }, { href: '/tools/social-media-image-editor', name: 'Image Editor', description: 'Create posts, carousels, stories, and thumbnails.', image: 'image-editor', Icon: Images }] as tool (tool.href)}
										<NavigationMenu.Link
											href={tool.href}
											active={isActive(tool.href)}
											class="group/tool focus-ring block overflow-hidden rounded-xl border bg-card p-0"
										>
											<div class="aspect-[3/2] overflow-hidden bg-black">
												<ThemeImage
													lightSrc={`/assets/screenshots/${tool.image}-light.webp`}
													darkSrc={`/assets/screenshots/${tool.image}-dark.webp`}
													alt=""
													width={1440}
													height={960}
													class="tool-preview size-full object-cover object-top transition-transform duration-300 group-hover/tool:scale-[1.03] group-focus-visible/tool:scale-[1.03]"
												/>
											</div>
											<span class="flex items-start gap-3 p-3">
												<span
													class="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"
												>
													<tool.Icon class="size-4" aria-hidden="true" />
												</span>
												<span>
													<span class="block text-sm font-semibold text-foreground"
														>{tool.name}</span
													>
													<span class="mt-0.5 block text-[13px] leading-5 text-muted-foreground"
														>{tool.description}</span
													>
												</span>
											</span>
										</NavigationMenu.Link>
									{/each}
								</div>
								<div class="mt-3 border-t pt-2">
									<NavigationMenu.Link
										href="/tools"
										active={isActive('/tools')}
										class="focus-ring min-h-10 w-full justify-between rounded-md px-3 text-sm font-semibold text-foreground"
									>
										All free tools
										<ArrowRight class="size-3.5" aria-hidden="true" />
									</NavigationMenu.Link>
								</div>
							</NavigationMenu.Content>
						</NavigationMenu.Item>
					{:else}
						<NavigationMenu.Item>
							<NavigationMenu.Link
								href={item.href}
								active={isActive(item.href)}
								aria-current={isActive(item.href) ? 'page' : undefined}
								class="focus-ring min-h-10 rounded-md px-3 text-sm font-medium text-muted-foreground hover:bg-muted/70 hover:text-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground data-active:bg-transparent data-active:hover:bg-muted/70"
							>
								{item.label}
							</NavigationMenu.Link>
						</NavigationMenu.Item>
					{/if}
				{/each}

				<NavigationMenu.Item>
					<NavigationMenu.Trigger
						disabled={!hydrated}
						aria-current={resourcesActive() ? 'page' : undefined}
						class={triggerClass}
					>
						Resources
					</NavigationMenu.Trigger>
					<NavigationMenu.Content class="resource-menu right-0 left-auto p-2">
						<div class="grid grid-cols-2 gap-2">
							{#each resourceGroups as group (group.label)}
								<div>
									<p class="px-3 pt-2 pb-1 text-xs font-semibold text-muted-foreground">
										{group.label}
									</p>
									<ul class="grid">
										{#each group.items as item (item.href)}
											{@const Icon = resourceIcons.get(item.href)}
											<li>
												<NavigationMenu.Link
													{...navigationHref(item.href)}
													active={isActive(item.href)}
													aria-current={isActive(item.href) ? 'page' : undefined}
													class="focus-ring w-full items-start gap-3 rounded-lg px-3 py-2.5"
												>
													{#if Icon}
														<Icon
															class="mt-0.5 size-4 shrink-0 text-muted-foreground"
															aria-hidden="true"
														/>
													{/if}
													<span class="min-w-0">
														<span class="block text-sm font-semibold text-foreground"
															>{item.label}</span
														>
														<span class="mt-0.5 block text-[13px] leading-5 text-muted-foreground"
															>{resourceDescriptions.get(item.href)}</span
														>
													</span>
												</NavigationMenu.Link>
											</li>
										{/each}
									</ul>
								</div>
							{/each}
						</div>
					</NavigationMenu.Content>
				</NavigationMenu.Item>
			</NavigationMenu.List>
		</NavigationMenu.Root>

		<div class="nav-actions flex items-center gap-1">
			<div class="hidden items-center gap-1 @7xl/header:flex">
				<a
					href={discordCommunityUrl}
					target="_blank"
					rel="noreferrer"
					class="focus-ring inline-flex size-10 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground"
					aria-label="OpenPost on Discord"
					title="OpenPost on Discord"
				>
					<PlatformIcon platform="discord" class="size-[18px]" />
				</a>
				<span class="mx-1.5 h-5 w-px bg-border" aria-hidden="true"></span>
			</div>
			<Button
				type="button"
				variant="ghost"
				size="icon"
				class={['hidden size-10 @5xl/header:inline-flex', waitingClass]}
				aria-label={mode.current === 'dark' ? 'Use light theme' : 'Use dark theme'}
				disabled={!hydrated}
				onclick={toggleMode}
			>
				<Sun class="hidden dark:block" /><Moon class="dark:hidden" />
			</Button>
			<a
				href={`${appUrl}/login`}
				class="focus-ring hidden min-h-10 items-center rounded-md px-2 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground @5xl/header:inline-flex @min-[68rem]/header:px-3"
				>Sign in</a
			>
			<Button href={managedSignupUrl} size="lg" class="nav-cta ml-1">
				Start free trial
				<ArrowRight data-icon="inline-end" class="hidden @min-[40rem]/header:block" />
			</Button>
			<Button
				variant="ghost"
				size="icon"
				class={['size-11 @5xl/header:hidden', waitingClass]}
				aria-label={mobileOpen ? 'Close navigation' : 'Open navigation'}
				aria-expanded={mobileOpen}
				aria-controls="mobile-navigation"
				bind:ref={mobileTrigger}
				onclick={() => (mobileOpen = !mobileOpen)}
			>
				{#if mobileOpen}<X />{:else}<Menu />{/if}
			</Button>
		</div>
	</div>

	{#if mobileOpen}
		<nav
			id="mobile-navigation"
			class="mobile-sheet fixed inset-x-0 top-16 bottom-0 overflow-y-auto overscroll-contain border-t bg-background @5xl/header:hidden"
			aria-label="Mobile navigation"
			transition:menuTransition
		>
			<div class="marketing-shell grid gap-6 pt-4 pb-8">
				<div>
					<p class="sheet-heading">Product</p>
					<ul>
						{#each primaryNavItems as item (item.href)}
							<li>
								<a
									href={resolve(item.href as '/')}
									aria-current={isActive(item.href) ? 'page' : undefined}
									class="sheet-row focus-ring"
									onclick={() => closeMobile(false)}
								>
									{item.label}
								</a>
							</li>
						{/each}
					</ul>
				</div>

				{#each resourceGroups as group (group.label)}
					<div>
						<p class="sheet-heading">{group.label}</p>
						<ul>
							{#each group.items as item (item.href)}
								<li>
									<a
										{...navigationHref(item.href)}
										aria-current={isActive(item.href) ? 'page' : undefined}
										class="sheet-row focus-ring"
										onclick={() => closeMobile(false)}
									>
										{item.label}
									</a>
								</li>
							{/each}
						</ul>
					</div>
				{/each}

				<div class="grid gap-3 border-t pt-5">
					<div class="flex flex-wrap items-center gap-2">
						<GitHubStarPill label="Star on GitHub" />
						<a
							href={discordCommunityUrl}
							target="_blank"
							rel="noreferrer"
							class="focus-ring inline-flex min-h-11 items-center gap-2 rounded-md border px-3.5 text-sm font-medium"
						>
							<PlatformIcon platform="discord" class="size-4" />
							Discord
						</a>
						<Button
							type="button"
							variant="ghost"
							size="icon"
							class="ml-auto size-11"
							aria-label={mode.current === 'dark' ? 'Use light theme' : 'Use dark theme'}
							disabled={!hydrated}
							onclick={toggleMode}
						>
							{#if mode.current === 'dark'}<Sun />{:else}<Moon />{/if}
						</Button>
					</div>
					<Button href={`${appUrl}/login`} variant="outline" class="h-12 w-full text-base"
						>Sign in</Button
					>
				</div>
			</div>
		</nav>
	{/if}
</header>

<style>
	:global(html[data-menu='asked'] [aria-controls='mobile-navigation']) {
		background: var(--secondary);
	}
	/* The hairline is always 1px, only its colour changes, so the bar never shifts. */
	.marketing-nav {
		container: header / inline-size;
		border-bottom: 1px solid transparent;
		/* Clear at rest, so the home page sky runs under it. */
		background: transparent;
		transition:
			background-color var(--theme-duration-slow, 240ms) var(--marketing-ease-out),
			border-color var(--theme-duration-slow, 240ms) var(--marketing-ease-out);
	}
	.marketing-nav[data-solid] {
		border-bottom-color: color-mix(in oklch, var(--border) 80%, transparent);
		background: color-mix(in oklch, var(--background) 94%, transparent);
	}

	.nav-actions {
		margin-inline-start: auto;
	}
	.marketing-nav .marketing-shell > a {
		min-inline-size: 44px;
	}
	.marketing-nav :global(.nav-cta) {
		padding-inline: 1rem;
		font-weight: 600;
	}

	@container header (width < 21rem) {
		.marketing-shell {
			width: calc(100% - 32px);
			gap: 8px;
		}
		.nav-actions :global(.nav-cta) {
			flex-shrink: 1;
			margin-inline: 0;
			padding-inline: 8px;
			white-space: normal;
			text-align: center;
		}
		.nav-actions :global([aria-controls='mobile-navigation']) {
			inline-size: 44px;
			block-size: 44px;
		}
		.mobile-sheet :global(a) {
			max-inline-size: 100%;
			padding-inline: 8px;
		}
	}

	/* The shadcn Content ships md:w-auto; each panel needs a real width. */
	:global(.platform-menu.platform-menu) {
		width: min(44rem, calc(100vw - 2rem));
		max-height: calc(100dvh - 6rem);
		overflow-y: auto;
	}

	:global(.resource-menu.resource-menu) {
		width: min(40rem, calc(100vw - 2rem));
	}

	:global(.tool-menu.tool-menu) {
		width: min(36rem, calc(100vw - 2rem));
	}

	.sheet-heading {
		padding-inline: 4px;
		padding-bottom: 4px;
		font-size: 13px;
		font-weight: 600;
		color: var(--muted-foreground);
	}
	.sheet-row {
		display: flex;
		align-items: center;
		min-height: 48px;
		padding-inline: 4px;
		border-radius: 6px;
		border-bottom: 1px solid color-mix(in oklch, var(--border) 60%, transparent);
		font-size: 17px;
		font-weight: 500;
		color: var(--foreground);
	}
	.sheet-row[aria-current='page'] {
		font-weight: 650;
		text-decoration: underline;
		text-underline-offset: 6px;
		text-decoration-color: var(--border);
	}

	@media (prefers-reduced-motion: reduce) {
		.marketing-nav :global(.tool-preview) {
			transform: none !important;
			transition: none !important;
		}
	}
</style>
