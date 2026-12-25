<!-- Batch photo slideshow dialog: duration, order, motion, transition, portrait pairing, and music fit. -->
<script lang="ts">
	import type { MediaMetadata } from '@openpost/editor-shared/media';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Input } from '@openpost/ui/components/input';
	import * as Select from '@openpost/ui/components/select';
	import { m } from '#lib/paraglide/messages.js';
	import { editorCommands } from '../commands/registry.ts';
	import {
		parseCommandReceiptIds,
		type PhotosSlideshowCommandArgs
	} from '../commands/layout-commands.ts';
	import { mediaPool } from '../media/pool.svelte.ts';
	import { sequenceStore } from '../sequences/sequence-store.svelte.ts';
	import { timelineStore } from '../timeline/stores/timeline-store.svelte.ts';
	import {
		computeSlideshowTimings,
		planSlideshowSlides,
		type SlideshowMovement,
		type SlideshowOrder
	} from '../timeline/photo-slideshow.ts';
	import { findTimelineMusicEndFrame } from '../timeline/actions/photo-slideshow.ts';

	let {
		open = $bindable(false),
		mediaIds,
		onapplied = () => {}
	}: {
		open?: boolean;
		mediaIds: string[];
		onapplied?: (itemIds: string[]) => void;
	} = $props();

	let seconds = $state(4);
	let order = $state<SlideshowOrder>('listed');
	let movement = $state<SlideshowMovement>('gentle');
	let transition = $state<'fade' | 'dipToColorDissolve' | 'slide' | 'none'>('fade');
	let transitionSeconds = $state(0.5);
	let pairPortraits = $state(true);
	let fitToMusic = $state(false);
	let selectedMusicId = $state<string>('__timeline__');
	let initializedKey = '';

	const photos = $derived(
		mediaIds
			.map((id) => mediaPool.get(id))
			.filter(
				(media): media is MediaMetadata =>
					media !== undefined &&
					(media.tags.includes('image') || media.mimeType.startsWith('image/'))
			)
	);
	const audioChoices = $derived(
		mediaPool.mediaList.filter(
			(media) => media.tags.includes('audio') || media.mimeType.startsWith('audio/')
		)
	);
	const existingMusicEnd = $derived(findTimelineMusicEndFrame(timelineStore.currentFrame));
	const hasMusicOption = $derived(existingMusicEnd !== null || audioChoices.length > 0);
	const isWideCanvas = $derived(sequenceStore.activeWidth > sequenceStore.activeHeight);

	const plannedSlides = $derived(
		planSlideshowSlides(photos, {
			canvasWidth: sequenceStore.activeWidth,
			canvasHeight: sequenceStore.activeHeight,
			order,
			movement,
			pairPortraits
		})
	);

	const targetMusicFrames = $derived.by(() => {
		if (!fitToMusic) return undefined;
		if (selectedMusicId !== '__timeline__') {
			const audio = mediaPool.get(selectedMusicId);
			if (audio && audio.duration > 0) return Math.round(audio.duration * timelineStore.fps);
		}
		if (existingMusicEnd !== null && existingMusicEnd > timelineStore.currentFrame) {
			return existingMusicEnd - timelineStore.currentFrame;
		}
		return undefined;
	});

	const timingPreview = $derived(
		computeSlideshowTimings({
			slideCount: plannedSlides.length,
			startFrame: timelineStore.currentFrame,
			fps: timelineStore.fps,
			secondsPerSlide: Math.max(0.2, Number(seconds) || 4),
			targetTotalFrames: targetMusicFrames
		})
	);

	$effect(() => {
		if (!open) {
			initializedKey = '';
			return;
		}
		const key = mediaIds.join(',');
		if (key === initializedKey) return;
		initializedKey = key;
		seconds = 4;
		order = 'listed';
		movement = 'gentle';
		transition = 'fade';
		transitionSeconds = 0.5;
		pairPortraits = true;
		fitToMusic = false;
		selectedMusicId =
			existingMusicEnd !== null ? '__timeline__' : (audioChoices[0]?.id ?? '__timeline__');
	});

	const orderLabels = {
		listed: m.video_editor_slideshow_order_listed,
		'date-taken': m.video_editor_slideshow_order_date,
		name: m.video_editor_slideshow_order_name
	} satisfies Record<SlideshowOrder, () => string>;

	const movementLabels = {
		gentle: m.video_editor_slideshow_movement_gentle,
		'zoom-in': m.video_editor_slideshow_movement_zoom_in,
		'zoom-out': m.video_editor_slideshow_movement_zoom_out,
		pan: m.video_editor_slideshow_movement_pan,
		none: m.common_none
	} satisfies Record<SlideshowMovement, () => string>;

	const transitionLabels = {
		fade: m.video_editor_slideshow_transition_crossfade,
		dipToColorDissolve: m.video_editor_slideshow_transition_dip,
		slide: m.video_editor_slideshow_transition_slide,
		none: m.common_none
	} satisfies Record<typeof transition, () => string>;

	async function applySlideshow(): Promise<void> {
		if (photos.length === 0) return;
		const music = fitToMusic && selectedMusicId !== '__timeline__' ? selectedMusicId : undefined;
		const payload: PhotosSlideshowCommandArgs = {
			media: photos.map((photo) => photo.id),
			seconds: Math.max(0.2, Number(seconds) || 4),
			order,
			movement,
			transition,
			transitionSeconds: Math.max(0.1, Math.min(5, Number(transitionSeconds) || 0.5)),
			pairPortraits,
			fitToMusic: fitToMusic && hasMusicOption
		};
		if (music) payload.music = music;
		const result = await editorCommands.invoke('photos.slideshow', payload);
		if (result.ok) {
			onapplied(parseCommandReceiptIds(result));
			open = false;
		}
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class="video-editor-theme flex max-h-[min(92dvh,40rem)] w-[calc(100%-1rem)] max-w-md flex-col gap-0 overflow-hidden border-border bg-popover p-0 text-popover-foreground shadow-2xl"
		data-density="editor"
	>
		<Dialog.Header class="border-b border-border px-4 py-3 pe-12">
			<Dialog.Title class="text-base">{m.video_editor_slideshow_title()}</Dialog.Title>
			<Dialog.Description class="text-xs text-muted-foreground tabular-nums">
				{m.video_editor_slideshow_summary({
					slides: plannedSlides.length,
					seconds: (timingPreview.totalFrames / timelineStore.fps).toFixed(1)
				})}
			</Dialog.Description>
		</Dialog.Header>

		<div class="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
			<div class="grid grid-cols-2 gap-2.5">
				<label class="space-y-1 text-xs">
					<span class="text-muted-foreground">{m.video_editor_slideshow_seconds_each()}</span>
					<Input
						type="number"
						min="0.5"
						max="60"
						step="0.5"
						disabled={fitToMusic && targetMusicFrames !== undefined}
						value={fitToMusic && targetMusicFrames !== undefined
							? Number(timingPreview.secondsPerSlide.toFixed(2))
							: seconds}
						oninput={(event) => {
							const parsed = Number(event.currentTarget.value);
							if (Number.isFinite(parsed) && parsed > 0) seconds = parsed;
						}}
						class="h-8 tabular-nums"
					/>
				</label>

				<div class="space-y-1 text-xs">
					<span class="block text-muted-foreground">{m.common_order()}</span>
					<Select.Root
						type="single"
						value={order}
						onValueChange={(value) => {
							if (value === 'listed' || value === 'date-taken' || value === 'name') order = value;
						}}
					>
						<Select.Trigger
							aria-label={m.common_order()}
							class="h-8! w-full! rounded-md! border-field-border! bg-field! px-2! text-xs! text-field-foreground!"
						>
							{orderLabels[order]()}
						</Select.Trigger>
						<Select.Content class="video-editor-theme">
							<Select.Item value="listed">{m.video_editor_slideshow_order_listed()}</Select.Item>
							<Select.Item value="date-taken">{m.video_editor_slideshow_order_date()}</Select.Item>
							<Select.Item value="name">{m.video_editor_slideshow_order_name()}</Select.Item>
						</Select.Content>
					</Select.Root>
				</div>
			</div>

			<div class="grid grid-cols-2 gap-2.5">
				<div class="space-y-1 text-xs">
					<span class="block text-muted-foreground">{m.video_editor_slideshow_movement()}</span>
					<Select.Root
						type="single"
						value={movement}
						onValueChange={(value) => {
							if (
								value === 'gentle' ||
								value === 'zoom-in' ||
								value === 'zoom-out' ||
								value === 'pan' ||
								value === 'none'
							) {
								movement = value;
							}
						}}
					>
						<Select.Trigger
							aria-label={m.video_editor_slideshow_movement()}
							class="h-8! w-full! rounded-md! border-field-border! bg-field! px-2! text-xs! text-field-foreground!"
						>
							{movementLabels[movement]()}
						</Select.Trigger>
						<Select.Content class="video-editor-theme">
							<Select.Item value="gentle">{m.video_editor_slideshow_movement_gentle()}</Select.Item>
							<Select.Item value="zoom-in"
								>{m.video_editor_slideshow_movement_zoom_in()}</Select.Item
							>
							<Select.Item value="zoom-out"
								>{m.video_editor_slideshow_movement_zoom_out()}</Select.Item
							>
							<Select.Item value="pan">{m.video_editor_slideshow_movement_pan()}</Select.Item>
							<Select.Item value="none">{m.common_none()}</Select.Item>
						</Select.Content>
					</Select.Root>
				</div>

				<div class="space-y-1 text-xs">
					<span class="block text-muted-foreground">{m.video_editor_slideshow_transition()}</span>
					<Select.Root
						type="single"
						value={transition}
						onValueChange={(value) => {
							if (
								value === 'fade' ||
								value === 'dipToColorDissolve' ||
								value === 'slide' ||
								value === 'none'
							) {
								transition = value;
							}
						}}
					>
						<Select.Trigger
							aria-label={m.video_editor_slideshow_transition()}
							class="h-8! w-full! rounded-md! border-field-border! bg-field! px-2! text-xs! text-field-foreground!"
						>
							{transitionLabels[transition]()}
						</Select.Trigger>
						<Select.Content class="video-editor-theme">
							<Select.Item value="fade"
								>{m.video_editor_slideshow_transition_crossfade()}</Select.Item
							>
							<Select.Item value="dipToColorDissolve"
								>{m.video_editor_slideshow_transition_dip()}</Select.Item
							>
							<Select.Item value="slide">{m.video_editor_slideshow_transition_slide()}</Select.Item>
							<Select.Item value="none">{m.common_none()}</Select.Item>
						</Select.Content>
					</Select.Root>
				</div>
			</div>

			{#if isWideCanvas}
				<label class="flex min-h-9 items-center gap-2 text-xs [@media(pointer:coarse)]:min-h-11">
					<Checkbox bind:checked={pairPortraits} />
					<span>{m.video_editor_slideshow_pair_portraits()}</span>
				</label>
			{/if}

			{#if hasMusicOption}
				<div class="space-y-2 border-t border-border pt-2.5">
					<label class="flex min-h-9 items-center gap-2 text-xs [@media(pointer:coarse)]:min-h-11">
						<Checkbox bind:checked={fitToMusic} />
						<span>{m.video_editor_slideshow_fit_music()}</span>
					</label>
					{#if fitToMusic && audioChoices.length > 0}
						<div class="space-y-1 text-xs">
							<span class="block text-muted-foreground"
								>{m.video_editor_slideshow_music_track()}</span
							>
							<Select.Root
								type="single"
								value={selectedMusicId}
								onValueChange={(value) => {
									if (value) selectedMusicId = value;
								}}
							>
								<Select.Trigger
									aria-label={m.video_editor_slideshow_music_track()}
									class="h-8! w-full! rounded-md! border-field-border! bg-field! px-2! text-xs! text-field-foreground!"
								>
									{selectedMusicId === '__timeline__'
										? m.video_editor_slideshow_music_existing()
										: (mediaPool.get(selectedMusicId)?.fileName ?? '')}
								</Select.Trigger>
								<Select.Content class="video-editor-theme">
									{#if existingMusicEnd !== null}
										<Select.Item value="__timeline__"
											>{m.video_editor_slideshow_music_existing()}</Select.Item
										>
									{/if}
									{#each audioChoices as audio (audio.id)}
										<Select.Item value={audio.id}>{audio.fileName}</Select.Item>
									{/each}
								</Select.Content>
							</Select.Root>
						</div>
					{/if}
				</div>
			{/if}
		</div>

		<Dialog.Footer class="flex-row justify-end gap-2 border-t border-border px-4 py-3">
			<Button variant="outline" onclick={() => (open = false)}>
				{m.common_cancel()}
			</Button>
			<Button disabled={photos.length === 0} onclick={applySlideshow}>
				{m.video_editor_slideshow_apply()}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
