<script lang="ts">
	import { untrack } from 'svelte';
	import { prefersReducedMotion } from '@openpost/dither/engine';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { releases } from '#lib/stores/releases.svelte.ts';
	import DitherGradient from './dither/dither-gradient.svelte';

	const id = $props.id();
	let index = $state(0);
	let activeDemo = $state<string>();
	let failed = $state(false);

	function showRelease(next: number) {
		activeDemo = undefined;
		index = next;
	}

	// Each opening starts at the newest release. Resetting on open rather than on close keeps
	// the release someone was reading in place while the dialog fades out.
	$effect.pre(() => {
		if (releases.open) untrack(() => showRelease(0));
	});

	const release = $derived(releases.history[index]);
	const shown = $derived(release.groups.reduce((sum, group) => sum + group.items.length, 0));
	const headings = $derived<Record<string, string>>({
		New: m.sidebar_new(),
		Fixed: m.release_fixed(),
		Improved: m.release_improved(),
		Security: m.settings_security(),
		Removed: m.release_removed(),
		Breaking: m.release_breaking()
	});
</script>

<Dialog.Root
	bind:open={releases.open}
	onOpenChange={(open) => {
		// Stop a playing demo at once; the release stays in view through the exit motion.
		if (!open) activeDemo = undefined;
	}}
>
	<Dialog.Content class="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
		<div class="flex shrink-0 overflow-hidden border-b">
			<div class="min-w-0 ps-[min(1.25rem,7.5vw)] pe-5 pt-5 pb-4 sm:px-6 sm:pt-6">
				<!-- Reserve the close target while letting longer titles wrap beneath it. -->
				<Dialog.Title
					class="text-xl font-semibold tracking-tight wrap-anywhere before:float-end before:h-8 before:w-8"
					>{m.release_whats_new()}</Dialog.Title
				>
				<Dialog.Description
					class="mt-1 flex flex-wrap items-center gap-x-2 text-sm"
					aria-live="polite"
				>
					<span dir="ltr" class="font-medium text-foreground">v{release.version}</span>
					{#if release.date}
						<span aria-hidden="true">·</span>
						<time datetime={release.date}
							>{new Date(release.date).toLocaleDateString(getLocaleTag(), {
								dateStyle: 'medium',
								timeZone: 'UTC'
							})}</time
						>
					{/if}
				</Dialog.Description>
			</div>
			<div
				class="horizon @container relative ms-auto max-w-2/5 flex-1 overflow-hidden mask-l-from-75% rtl:-scale-x-100 forced-colors:hidden"
				aria-hidden="true"
			>
				<div dir="ltr" class="hidden @min-[8.5rem]:block">
					<div class="sun absolute end-12 -bottom-9 size-24 overflow-hidden rounded-full">
						<DitherGradient direction="down" opacity={0.85} />
					</div>
					<div class="slope absolute inset-x-0 bottom-0 h-12 translate-y-4 skew-y-[-9deg]">
						<DitherGradient direction="up" opacity={0.48} />
					</div>
					<svg
						class="grid-floor absolute inset-x-0 bottom-0 hidden h-7 w-full text-action-focal"
						viewBox="0 0 200 28"
						preserveAspectRatio="none"
						fill="none"
						stroke="currentColor"
					>
						<path d="M0 1H200M0 4H200M0 9H200M0 17H200M0 27H200" />
						<path
							d="M56 1L-32 28M67 1L1 28M78 1L34 28M89 1L67 28M100 1V28M111 1L133 28M122 1L166 28M133 1L199 28M144 1L232 28"
						/>
					</svg>
				</div>
			</div>
		</div>
		{#key release.version}
			<div class="min-h-0 space-y-5 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6">
				{#each release.groups as group (group.kind)}
					<section>
						<h3 class="mb-2 flex items-center gap-2 text-sm font-semibold">
							{#if group.kind === 'Fixed'}
								<ThemeIcon role="check" class="size-4 text-success-foreground" />
							{:else}
								<ThemeIcon
									role={group.kind === 'New' ? 'sparkles' : 'history'}
									class="size-4 text-action-focal"
								/>
							{/if}
							{headings[group.kind] ?? group.kind}
						</h3>
						<ul class="space-y-2.5 ps-6 text-sm leading-relaxed text-foreground/85">
							{#each group.items as item, i (i)}
								{@const itemId = `${id}-${group.kind}-${i}`}
								{@const expanded = activeDemo === itemId}
								<li dir="auto" class="wrap-anywhere">
									<span id={itemId}>{item.text}</span>
									{#if item.demo}
										<button
											type="button"
											aria-expanded={expanded}
											aria-describedby={itemId}
											class="inline-flex min-h-6 items-center gap-1 rounded-sm align-middle text-xs font-medium text-action-focal hover:underline focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
											onclick={() => {
												failed = false;
												activeDemo = expanded ? undefined : itemId;
											}}
										>
											{#if expanded}
												<ThemeIcon role="chevron-up" class="size-3.5" />
												{m.release_hide_demo()}
											{:else}
												<ProtectedIcon icon="play" class="size-3.5" />
												{m.release_play_demo()}
											{/if}
										</button>
										{#if expanded}
											{#if failed}
												<p role="status" class="mt-1 text-sm">
													{m.preview_video_error()}
													<a
														class="underline underline-offset-2"
														href={item.demo}
														target="_blank"
														rel="noopener noreferrer">{m.release_open_demo()}</a
													>
												</p>
											{:else}
												<video
													class="mt-2 block aspect-[10/9] max-h-[45dvh] w-full rounded-md border bg-muted object-contain"
													{@attach (node) => node.scrollIntoView({ block: 'nearest' })}
													loop={!prefersReducedMotion()}
													aria-labelledby={itemId}
													src={item.demo}
													muted
													controls
													playsinline
													autoplay
													onerror={() => (failed = true)}
												></video>
											{/if}
										{/if}
									{/if}
								</li>
							{/each}
						</ul>
					</section>
				{:else}
					<p class="text-sm">{m.release_maintenance()}</p>
				{/each}
			</div>
		{/key}
		<div
			class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t px-3 py-2 sm:px-4 sm:py-3"
		>
			<Button
				variant="ghost"
				size="sm"
				multiline
				class="min-h-8 max-w-fit min-w-0 flex-[1_1_8rem] py-1 text-start"
				href={`https://openpo.st/changelog#v${release.version}`}
				target="_blank"
				rel="noopener noreferrer"
			>
				<span class="text-balance wrap-anywhere">
					{#if release.galleryDemoCount === 1}
						{m.release_all_with_demo({ count: release.total })}
					{:else if release.galleryDemoCount}
						{m.release_all_with_demos({ count: release.total, demos: release.galleryDemoCount })}
					{:else if release.total > 1 && release.total > shown}
						{m.release_view_all({ count: release.total })}
					{:else}
						{m.release_full()}
					{/if}
				</span>
				<ThemeIcon role="external-link" class="size-3.5 text-muted-foreground" />
			</Button>
			<div class="ms-auto flex gap-1">
				<Button
					size="icon-sm"
					variant="outline"
					aria-label={m.release_older()}
					disabled={index === releases.history.length - 1}
					onclick={() => showRelease(index + 1)}
				>
					<ThemeIcon role="chevron-left" />
				</Button>
				<Button
					size="icon-sm"
					variant="outline"
					aria-label={m.release_newer()}
					disabled={index === 0}
					onclick={() => showRelease(index - 1)}
				>
					<ThemeIcon role="chevron-right" />
				</Button>
			</div>
		</div>
	</Dialog.Content>
</Dialog.Root>

<style>
	@scope ([data-theme-id='dither-orange']) to ([data-theme-id]) {
		.horizon {
			max-width: 15rem;
		}

		.sun {
			inset-inline-end: calc(50% - 2rem);
			bottom: 1.75rem;
			width: 4rem;
			height: 2.875rem;
			transform: scaleY(-1);
			mask-image: linear-gradient(
				black 6%,
				transparent 6% 12%,
				black 12% 24%,
				transparent 24% 29%,
				black 29% 44%,
				transparent 44% 49%,
				black 49%
			);
			border-radius: 0 0 2rem 2rem;
		}

		.slope {
			display: none;
		}

		.grid-floor {
			display: block;
			mask-image: linear-gradient(black, transparent 98%);
			shape-rendering: crispEdges;
		}
	}
</style>
