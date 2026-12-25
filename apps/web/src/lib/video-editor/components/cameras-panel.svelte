<!--
	Every angle of the camera group at the playhead, in step with the program.
	Click or 1 to 9 cuts, with Shift the current piece changes. All edits run the
	multicam commands that agents use.
-->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import AppSelect from '#lib/components/app-select.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { cameraKeyCommands } from '#lib/video-editor/commands/multicam-commands.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { colorGradeTileEffects } from '#lib/video-editor/effects/color-grade-thumbnail.ts';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import { PROXY_MAX_HEIGHT } from '#lib/video-editor/media/proxy-protocol.ts';
	import {
		fileTimeAt,
		groupTimeAt,
		windowAt,
		type AngleWindow
	} from '#lib/video-editor/multicam/angles.ts';
	import { camerasView } from '#lib/video-editor/multicam/cameras-view.svelte.ts';
	import { decodeBudget, liveAngles } from '#lib/video-editor/multicam/live-angles.ts';
	import {
		angleHasSound,
		cameraPieceAt,
		effectsOnAngle,
		groupOf,
		pieceTiming
	} from '#lib/video-editor/multicam/multicam-actions.ts';
	import { playhead } from '#lib/video-editor/preview/playhead.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import CameraTile from './camera-tile.svelte';

	const piece = $derived(cameraPieceAt(playhead.frame));
	const group = $derived(groupOf(piece));
	const clock = $derived(piece && group ? pieceTiming(piece, group) : null);
	const time = $derived(clock ? groupTimeAt(clock, playhead.frame, timelineStore.fps) : null);
	const pictures = $derived(group?.angles.filter((angle) => angle.picture) ?? []);
	const shownAngle = $derived(pictures.find((angle) => angle.id === piece?.multicam?.angleId));
	const sounds = $derived(group?.angles.filter(angleHasSound) ?? []);
	const playing = $derived(editorSession.isPlaying);
	const transportRate = $derived(editorSession.playbackRate);

	let behind = $state.raw<ReadonlySet<string>>(new Set());
	let wideAngleId = $state('');
	let sharedMicNotice = $state(false);
	let lastGroupId = '';
	const groupId = $derived(group?.id ?? '');
	$effect(() => {
		if (groupId !== lastGroupId) {
			lastGroupId = groupId;
			wideAngleId = '';
			sharedMicNotice = false;
		} else if (wideAngleId && !pictures.some((angle) => angle.id === wideAngleId)) {
			wideAngleId = '';
		}
	});
	const wideAngle = $derived(pictures.find((angle) => angle.id === wideAngleId) ?? pictures[0]);
	const live = $derived(
		liveAngles(
			pictures.map((angle) => {
				const media = mediaPool.get(angle.windows[0]?.item.mediaId ?? '');
				if (!media) return { id: angle.id, pixelRate: 0 };
				const height = camerasView.usesProxy(media)
					? Math.min(media.height, PROXY_MAX_HEIGHT)
					: media.height;
				return {
					id: angle.id,
					pixelRate: height * height * (media.width / media.height) * (media.fps || 30)
				};
			}),
			decodeBudget(navigator.hardwareConcurrency || 4),
			behind
		)
	);
	// A new playback run gives every angle another chance.
	$effect(() => {
		if (!playing) behind = new Set();
	});

	const mediaIds = $derived(
		pictures.flatMap((angle) => angle.windows.flatMap(({ item }) => item.mediaId ?? []))
	);
	$effect(() => {
		camerasView.mediaIds = mediaIds;
	});

	let tiles = $state<Record<string, ReturnType<typeof CameraTile>>>({});
	onMount(() => {
		camerasView.handOver = (angleId) => void tiles[angleId]?.handOver();
		return editorCommands.register(cameraKeyCommands, {
			surface: { scope: 'preview', isActive: () => group !== null }
		});
	});
	onDestroy(() => {
		camerasView.handOver = null;
		camerasView.mediaIds = [];
	});

	/** The file and its second at the playhead; the nearest clip keeps the tile open when it is off. */
	function shownWindow(windows: AngleWindow[]): AngleWindow | undefined {
		return (
			(time === null ? undefined : windowAt({ windows }, time)) ??
			windows.toSorted(
				(left, right) => Math.abs(left.start - (time ?? 0)) - Math.abs(right.start - (time ?? 0))
			)[0]
		);
	}

	let matchingColors = $state(false);
	async function matchCameraColors(): Promise<void> {
		if (!piece || pictures.length < 2 || matchingColors) return;
		matchingColors = true;
		try {
			await editorCommands.invoke('multicam.matchColors', { itemId: piece.id });
		} finally {
			matchingColors = false;
		}
	}
	function pick(number: number, whole: boolean): void {
		sharedMicNotice = false;
		void editorCommands.invoke('multicam.switch', { angle: number, cut: !whole });
	}
	async function autoCut(mode: 'speaker' | 'interval' | 'beats'): Promise<void> {
		sharedMicNotice = false;
		const result = await editorCommands.invoke('multicam.autoSwitch', {
			itemId: piece?.id,
			mode,
			...(wideAngleId ? { wideAngle: wideAngleId } : undefined)
		});
		if (!result.ok && result.code === 'sound-too-similar') {
			sharedMicNotice = true;
		}
	}
	function useWideShot(): void {
		if (!piece || !wideAngle) return;
		sharedMicNotice = false;
		void editorCommands.invoke('multicam.setAngles', {
			itemId: piece.id,
			cuts: [{ at: 0, angle: wideAngle.id }]
		});
	}
</script>

<section
	class="flex min-h-0 w-full min-w-0 flex-1 flex-col bg-[var(--video-editor-canvas)]"
	aria-labelledby="video-editor-cameras-title"
	data-cameras-panel
>
	<header
		class="flex min-h-8 shrink-0 flex-wrap items-center gap-1 border-b border-[var(--video-editor-border)] py-1 ps-3 pe-1 text-xs"
	>
		<h2 id="video-editor-cameras-title" class="min-w-0 flex-1 truncate font-medium">
			{m.video_editor_multicam_cameras()}
		</h2>
		{#if group}
			<DropdownMenu.Root>
				<DropdownMenu.Trigger>
					{#snippet child({ props })}
						<Button {...props} size="xs" variant="ghost">
							{m.video_editor_multicam_auto()}
							<ThemeIcon role="chevron-down" class="size-3 opacity-70" />
						</Button>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.Content align="end" class="video-editor-theme min-w-44">
					<DropdownMenu.Item onclick={() => autoCut('speaker')}>
						{m.video_editor_multicam_by_speaker()}
					</DropdownMenu.Item>
					<DropdownMenu.Item onclick={() => autoCut('beats')}>
						{m.video_editor_multicam_by_beats()}
					</DropdownMenu.Item>
					<DropdownMenu.Item onclick={() => autoCut('interval')}>
						{m.video_editor_multicam_by_interval()}
					</DropdownMenu.Item>
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		{/if}
		<Button
			size="icon-xs"
			variant="ghost"
			class="[@media(pointer:coarse)]:size-11"
			aria-label={m.common_close()}
			onclick={() => (camerasView.open = false)}
		>
			<ThemeIcon role="close" />
		</Button>
	</header>
	{#if group}
		{#if sharedMicNotice}
			<div class="border-b border-[var(--video-editor-border)] px-2 py-1.5">
				<InlineNotice tone="info" size="compact" message={m.video_editor_multicam_similar()}>
					{#snippet actions()}
						{#if wideAngle}
							<Button size="xs" variant="outline" onclick={useWideShot}>
								{m.video_editor_multicam_use_wide()}
							</Button>
						{/if}
					{/snippet}
				</InlineNotice>
			</div>
		{/if}
		<div
			class="grid min-h-0 flex-1 auto-rows-min content-start gap-1.5 overflow-y-auto p-1.5 {pictures.length >
			4
				? 'grid-cols-3'
				: 'grid-cols-2'}"
		>
			{#each pictures as angle (angle.id)}
				{@const window = shownWindow(angle.windows)}
				{@const media = mediaPool.get(window?.item.mediaId ?? '')}
				<CameraTile
					bind:this={tiles[angle.id]}
					number={angle.number}
					name={angle.name}
					url={media ? camerasView.urlFor(media) : undefined}
					fileTime={window && time !== null && windowAt(angle, time)
						? fileTimeAt(window, time)
						: null}
					rate={(clock?.rate ?? 1) * (window?.rate ?? 1)}
					{transportRate}
					grade={piece && window
						? colorGradeTileEffects(effectsOnAngle(piece, group, angle, window))
						: []}
					{playing}
					live={live.has(angle.id)}
					active={piece?.multicam?.angleId === angle.id}
					onpick={(whole) => pick(angle.number, whole)}
					onbehind={() => (behind = new Set([...behind, angle.id]))}
				/>
			{/each}
		</div>
		<div
			class="flex shrink-0 flex-wrap items-center gap-1 border-t border-[var(--video-editor-border)] px-1.5 py-1 text-xs"
		>
			<AppSelect
				class="h-[var(--editor-22,22px)] w-auto max-w-56 min-w-24 rounded-[var(--editor-radius,5px)] px-1.5 text-xs md:data-[size=default]:h-[var(--editor-22,22px)] [@media(pointer:coarse)]:h-11"
				ariaLabel={m.video_editor_layout_sound_from()}
				value={group.soundId}
				options={sounds.map((angle) => ({
					value: angle.id,
					label: m.video_editor_multicam_sound_of({ name: angle.name })
				}))}
				onValueChange={(sound) => {
					if (sound !== group.soundId)
						void editorCommands.invoke('multicam.setSound', { itemId: piece?.id, sound });
				}}
			/>
			{#if pictures.length >= 3}
				<div class="flex max-w-full min-w-0 items-center gap-1">
					<span id="video-editor-cameras-wide-label" class="shrink-0 text-muted-foreground">
						{m.video_editor_multicam_wide_shot()}
					</span>
					<AppSelect
						class="h-[var(--editor-22,22px)] w-auto max-w-36 min-w-0 rounded-[var(--editor-radius,5px)] px-1.5 text-xs md:data-[size=default]:h-[var(--editor-22,22px)] [@media(pointer:coarse)]:h-11"
						ariaLabel={m.video_editor_multicam_wide_shot()}
						value={wideAngleId}
						options={[
							{ value: '', label: m.common_none() },
							...pictures.map((angle) => ({
								value: angle.id,
								label: angle.name
							}))
						]}
						onValueChange={(value) => {
							wideAngleId = value;
						}}
					/>
				</div>
			{/if}
			<Button
				size="xs"
				variant="ghost"
				class="ms-auto max-w-full min-w-0 [@media(pointer:coarse)]:min-h-11"
				disabled={pictures.length < 2 || matchingColors}
				onclick={() => void matchCameraColors()}
				data-cameras-match-colors
			>
				<ThemeIcon role="sparkles" class="size-3 opacity-80" />
				<span class="truncate"
					>{matchingColors
						? m.video_editor_color_match_matching()
						: m.video_editor_multicam_match_to({ name: shownAngle?.name ?? '' })}</span
				>
			</Button>
		</div>
	{:else}
		<p class="m-auto px-4 text-center text-xs text-[var(--video-editor-muted)]">
			{m.video_editor_multicam_none()}
		</p>
	{/if}
</section>
