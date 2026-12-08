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
	import { Button } from '@openpost/ui/components/button';
	import * as NavigationMenu from '@openpost/ui/components/navigation-menu';
	import ThemeImage from './ThemeImage.svelte';
	import GitHubStarPill from './GitHubStarPill.svelte';
	import { appUrl, docsUrl, managedSignupUrl, marketingNavigation, platforms } from '../_marketing';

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

	let mobileOpen = $state(false);
	let mobileTrigger = $state<HTMLButtonElement | null>(null);
	let hydrated = $state(false);
	onMount(() => {
		hydrated = true;
	});
	const currentPath = $derived(page.url.pathname);
	const primaryNavItems = marketingNavigation.primary;
	const resourceGroups: readonly ResourceGroup[] = marketingNavigation.resourceGroups;
	const navigationResourceItems = resourceGroups.flatMap((group) => group.items);
	const mobileNavItems = marketingNavigation.mobile.filter(
		(item) => !primaryNavItems.some((primary) => primary.href === item.href)
	);

	function isActive(href: string): boolean {
		if (href.startsWith('http')) return false;
		if (href === '/#product') return currentPath === '/';
		return currentPath === href || currentPath.startsWith(`${href}/`);
	}

	function resourcesActive(): boolean {
		return navigationResourceItems.some((item) => isActive(item.href));
	}

	/** Opens and closes the mobile menu with a short fade and drop; reduced motion keeps the fade. */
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
</script>

<svelte:window
	onkeydown={(event) => {
		if (!mobileOpen || event.key !== 'Escape' || event.defaultPrevented) return;
		const target = event.target;
		if (!(target instanceof Element)) return;
		if (target !== mobileTrigger && !target.closest('#mobile-navigation')) return;
		event.preventDefault();
		mobileOpen = false;
		mobileTrigger?.focus();
	}}
/>

<header class="marketing-nav sticky top-0 z-40">
	<div class="marketing-shell flex min-h-16 items-center justify-between gap-4">
		<div class="flex min-w-0 items-center gap-3">
			<a
				class="focus-ring inline-flex min-h-11 items-center gap-2 rounded-md"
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
				<span class="font-brand text-sm leading-none font-semibold tracking-[-0.02em]"
					>OpenPost</span
				>
			</a>
			<GitHubStarPill />
		</div>

		<NavigationMenu.Root
			viewport={false}
			class="absolute left-1/2 hidden -translate-x-1/2 lg:flex"
			aria-label="Primary navigation"
		>
			<NavigationMenu.List>
				{#each primaryNavItems as item (item.href)}
					{#if item.href === '/platforms'}
						<NavigationMenu.Item>
							<NavigationMenu.Trigger
								disabled={!hydrated}
								aria-current={isActive(item.href) ? 'page' : undefined}
								class="focus-ring h-11 min-h-11 rounded-md px-3 text-sm text-muted-foreground hover:bg-muted/70 hover:text-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground data-open:bg-muted data-open:text-foreground"
							>
								{item.label}
							</NavigationMenu.Trigger>
							<NavigationMenu.Content class="platform-menu left-1/2 -translate-x-1/2 p-0">
								<div class="flex items-center justify-between gap-5 border-b px-4 py-3.5">
									<div>
										<p class="text-sm font-semibold text-foreground">Publishing destinations</p>
										<p class="mt-0.5 text-xs text-muted-foreground">
											Formats, setup needs, limits, and live-test notes.
										</p>
									</div>
									<div class="flex shrink-0 items-center gap-4">
										<NavigationMenu.Link
											href="/platforms"
											active={isActive('/platforms')}
											class="focus-ring min-h-9 gap-1.5 rounded-md px-2.5 text-xs font-semibold text-foreground"
										>
											View all
											<ArrowRight class="size-3.5" aria-hidden="true" />
										</NavigationMenu.Link>
									</div>
								</div>

								<ul class="grid gap-1 p-2 md:grid-cols-2">
									{#each platforms as platform (platform.slug)}
										<li>
											<NavigationMenu.Link
												href={`/platforms/${platform.slug}`}
												active={isActive(`/platforms/${platform.slug}`)}
												aria-current={isActive(`/platforms/${platform.slug}`) ? 'page' : undefined}
												class="group/platform-link focus-ring min-h-14 w-full gap-3 rounded-lg px-3 py-2.5"
											>
												<span
													class="flex h-12 w-14 shrink-0 items-center justify-center rounded-lg border bg-background text-foreground"
												>
													<PlatformGlyph platform={platform.slug} class="size-6" />
												</span>
												<span class="min-w-0 flex-1">
													<span class="block text-sm font-semibold text-foreground"
														>{platform.name}</span
													>
													<span class="mt-0.5 block truncate text-xs text-muted-foreground"
														>{platform.tag}</span
													>
												</span>
												<ArrowRight
													class="size-3.5 -translate-x-1 text-muted-foreground opacity-0 transition group-hover/platform-link:translate-x-0 group-hover/platform-link:opacity-100 group-focus-visible/platform-link:translate-x-0 group-focus-visible/platform-link:opacity-100"
													aria-hidden="true"
												/>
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
								class="focus-ring h-11 min-h-11 rounded-md px-3 text-sm text-muted-foreground hover:bg-muted/70 hover:text-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground data-open:bg-muted data-open:text-foreground"
							>
								{item.label}
							</NavigationMenu.Trigger>
							<NavigationMenu.Content class="tool-menu left-1/2 -translate-x-1/2 p-3">
								<div class="grid grid-cols-2 gap-3">
									<NavigationMenu.Link
										href="/tools/social-media-video-editor"
										active={isActive('/tools/social-media-video-editor')}
										class="group/tool focus-ring block overflow-hidden rounded-xl border bg-card p-0"
									>
										<div class="aspect-[3/2] overflow-hidden bg-black">
											<ThemeImage
												lightSrc="/assets/screenshots/video-editor-light.webp"
												darkSrc="/assets/screenshots/video-editor-dark.webp"
												alt=""
												width={1440}
												height={960}
												class="tool-preview size-full object-cover object-top transition-transform duration-300 group-hover/tool:scale-[1.03] group-focus-visible/tool:scale-[1.03]"
											/>
										</div>
										<span class="flex items-start gap-3 p-3">
											<span
												class="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary transition-colors group-hover/tool:bg-primary group-hover/tool:text-primary-foreground group-focus-visible/tool:bg-primary group-focus-visible/tool:text-primary-foreground"
											>
												<Clapperboard class="size-4" aria-hidden="true" />
											</span>
											<span>
												<span class="block text-sm font-semibold text-foreground">Video Editor</span
												>
												<span class="mt-0.5 block text-xs leading-5 text-muted-foreground"
													>Cut, caption, record, and export for social video.</span
												>
											</span>
										</span>
									</NavigationMenu.Link>

									<NavigationMenu.Link
										href="/tools/social-media-image-editor"
										active={isActive('/tools/social-media-image-editor')}
										class="group/tool focus-ring block overflow-hidden rounded-xl border bg-card p-0"
									>
										<div class="aspect-[3/2] overflow-hidden bg-black">
											<ThemeImage
												lightSrc="/assets/screenshots/image-editor-light.webp"
												darkSrc="/assets/screenshots/image-editor-dark.webp"
												alt=""
												width={1440}
												height={960}
												class="tool-preview size-full object-cover object-top transition-transform duration-300 group-hover/tool:scale-[1.03] group-focus-visible/tool:scale-[1.03]"
											/>
										</div>
										<span class="flex items-start gap-3 p-3">
											<span
												class="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary transition-colors group-hover/tool:bg-primary group-hover/tool:text-primary-foreground group-focus-visible/tool:bg-primary group-focus-visible/tool:text-primary-foreground"
											>
												<Images class="size-4" aria-hidden="true" />
											</span>
											<span>
												<span class="block text-sm font-semibold text-foreground">Image Editor</span
												>
												<span class="mt-0.5 block text-xs leading-5 text-muted-foreground"
													>Create posts, carousels, stories, and thumbnails.</span
												>
											</span>
										</span>
									</NavigationMenu.Link>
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
								class="focus-ring min-h-11 rounded-md px-3 text-sm font-medium text-muted-foreground hover:bg-muted/70 hover:text-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground data-active:bg-transparent data-active:hover:bg-muted/70"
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
						class="focus-ring h-11 min-h-11 rounded-md px-3 text-sm text-muted-foreground hover:bg-muted/70 hover:text-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground data-open:bg-muted data-open:text-foreground"
					>
						Resources
					</NavigationMenu.Trigger>
					<NavigationMenu.Content class="resource-menu right-0 left-auto p-2">
						<div class="grid grid-cols-[1.15fr_1fr] divide-x">
							{#each resourceGroups as group (group.label)}
								<div class="px-2 py-1">
									<p class="px-3 pt-2 pb-2 text-xs font-medium text-muted-foreground">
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
													class="focus-ring min-h-11 w-full gap-2.5 rounded-md px-3 text-sm font-medium text-foreground"
												>
													{#if Icon}
														<Icon
															class="size-4 shrink-0 text-muted-foreground"
															aria-hidden="true"
														/>
													{/if}
													{item.label}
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

		<div class="hidden items-center gap-1.5 lg:flex">
			<Button
				type="button"
				variant="ghost"
				size="icon"
				class="size-11"
				aria-label={mode.current === 'dark' ? 'Use light theme' : 'Use dark theme'}
				disabled={!hydrated}
				onclick={toggleMode}
			>
				{#if mode.current === 'dark'}<Sun />{:else}<Moon />{/if}
			</Button>
			<Button href={`${appUrl}/login`} variant="ghost" size="sm">Sign in</Button>
			<Button href={managedSignupUrl} size="sm">
				Get started
				<ArrowRight data-icon="inline-end" />
			</Button>
		</div>

		<Button
			variant="ghost"
			size="icon"
			class="size-11 lg:hidden"
			aria-label={mobileOpen ? 'Close navigation' : 'Open navigation'}
			aria-expanded={mobileOpen}
			disabled={!hydrated}
			aria-controls="mobile-navigation"
			bind:ref={mobileTrigger}
			onclick={() => (mobileOpen = !mobileOpen)}
		>
			{#if mobileOpen}<X />{:else}<Menu />{/if}
		</Button>
	</div>

	{#if mobileOpen}
		<nav
			id="mobile-navigation"
			class="max-h-[calc(100dvh-4rem)] overflow-y-auto border-t bg-background lg:hidden"
			aria-label="Mobile navigation"
			transition:menuTransition
		>
			<div class="marketing-shell grid gap-1 py-4">
				{#each primaryNavItems as item (item.href)}
					<a
						href={resolve(item.href as '/')}
						aria-current={isActive(item.href) ? 'page' : undefined}
						class={[
							'focus-ring flex min-h-11 items-center rounded-md px-3 text-sm font-medium',
							isActive(item.href) ? 'font-semibold text-foreground' : 'text-muted-foreground'
						]}
						onclick={() => (mobileOpen = false)}
					>
						{item.label}
					</a>
				{/each}

				<p class="mt-3 px-3 pt-3 text-xs font-semibold text-muted-foreground">Resources</p>
				<div class="grid grid-cols-2 gap-1">
					{#each mobileNavItems as item (item.href)}
						<a
							{...navigationHref(item.href)}
							aria-current={isActive(item.href) ? 'page' : undefined}
							class="focus-ring flex min-h-11 items-center rounded-md px-3 text-sm text-muted-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground"
							onclick={() => (mobileOpen = false)}
						>
							{item.label}
						</a>
					{/each}
				</div>
				<div class="mt-4 grid grid-cols-[auto_1fr] gap-2 border-t pt-4">
					<Button
						type="button"
						variant="ghost"
						size="icon"
						class="size-11"
						aria-label={mode.current === 'dark' ? 'Use light theme' : 'Use dark theme'}
						disabled={!hydrated}
						onclick={toggleMode}
					>
						{#if mode.current === 'dark'}<Sun />{:else}<Moon />{/if}
					</Button>
					<Button href={managedSignupUrl} size="sm">Get started</Button>
				</div>
			</div>
		</nav>
	{/if}
</header>

<style>
	.marketing-nav {
		border-bottom: 1px solid color-mix(in oklch, var(--border) 70%, transparent);
		background: color-mix(in oklch, var(--background) 88%, transparent);
		backdrop-filter: blur(18px) saturate(140%);
	}

	/* The shadcn Content ships md:w-auto; the destinations panel needs a real width. */
	:global(.platform-menu.platform-menu) {
		width: min(46rem, calc(100vw - 2rem));
		max-height: calc(100dvh - 7rem);
		overflow-y: auto;
	}

	:global(.resource-menu.resource-menu) {
		width: min(28rem, calc(100vw - 2rem));
	}

	:global(.tool-menu.tool-menu) {
		width: min(38rem, calc(100vw - 2rem));
	}

	@media (prefers-reduced-motion: reduce) {
		.tool-preview {
			transform: none !important;
			transition: none !important;
		}
	}
</style>
