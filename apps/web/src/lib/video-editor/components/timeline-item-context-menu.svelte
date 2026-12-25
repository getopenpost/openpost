<!--
	Clip context menu. The top level holds the everyday edits, and a
	multi-selection leads with nest, repeat and link. Audio, Captions, Color,
	Enhance and Arrange open as submenus, and the deletes come last. Every entry
	runs a registered command or opens the dialog that owns the edit;
	availability comes from the same commands and timeline actions the
	shortcuts use.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { innerWidth } from 'svelte/reactivity/window';
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { formatShortcutBinding, type EditorShortcutId } from '@openpost/editor-shared/settings';
	import { keyboardShortcuts } from '#lib/video-editor/settings/keyboard-shortcuts.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { itemClipboardStore } from '#lib/video-editor/timeline/stores/item-clipboard-store.svelte.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import { canExtractEmbeddedSubtitles } from '#lib/video-editor/media/embedded-subtitle-service.ts';
	import { getTextItemPlainText } from '#lib/video-editor/typography/text-item-spans.ts';
	import { hasColorGrade } from '#lib/video-editor/effects/color-grade.ts';
	import { colorPreviewStore } from '#lib/video-editor/effects/color-preview-store.svelte.ts';
	import { canTrimItemToPlayhead } from '#lib/video-editor/timeline/actions/trim-playhead.ts';
	import { isTrackEffectivelyLocked } from '#lib/video-editor/timeline/utils/track-groups.ts';
	import { joinableItemNeighbors } from '#lib/video-editor/timeline/join-items.ts';
	import { canDetachAudio } from '../timeline/actions/detach-audio';
	import { findAudioTail } from '../timeline/audio-tail';
	import { reframeTargets } from '../timeline/actions/reframe';
	import { syncableClipCount } from '../timeline/actions/sync-clips';
	import type { CaptionConsolidationOptions } from '#lib/video-editor/timeline/actions/captions.ts';
	import { groupOf } from '#lib/video-editor/multicam/multicam-actions.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import type { EditorCommandArguments } from '#lib/video-editor/commands/types.ts';
	import { cornerLabel } from '#lib/video-editor/commands/pin-picture-commands.ts';
	import {
		canPinPicture,
		PICTURE_CORNERS
	} from '#lib/video-editor/timeline/actions/pin-picture.ts';
	import { clipEnhanceAvailability } from '#lib/video-editor/media/processing/clip-enhance.ts';

	let {
		itemIds,
		primaryId,
		canFreeze,
		canJoinSelection,
		canLinkSelection,
		canUnlinkSelection,
		bentoAvailable,
		captionConsolidationTarget,
		clearableKeyframeCount,
		lockedAnimatedSelectionCount,
		freezeFramePending,
		sceneScanPending,
		transcriptionPendingItemIds,
		onconsolidatecaptions,
		onopenbento,
		onclearkeyframes,
		onrepeat
	}: {
		itemIds: string[];
		primaryId: string;
		canFreeze: boolean;
		canJoinSelection: boolean;
		canLinkSelection: boolean;
		canUnlinkSelection: boolean;
		bentoAvailable: boolean;
		captionConsolidationTarget: CaptionConsolidationOptions | null;
		clearableKeyframeCount: number;
		lockedAnimatedSelectionCount: number;
		freezeFramePending: boolean;
		sceneScanPending: boolean;
		transcriptionPendingItemIds: readonly string[];
		onconsolidatecaptions: () => void;
		onopenbento: () => void;
		onclearkeyframes: () => void;
		onrepeat: () => void;
	} = $props();

	const primaryItem = $derived(timelineStore.itemById.get(primaryId));
	const primaryMedia = $derived(
		primaryItem?.mediaId ? mediaPool.get(primaryItem.mediaId) : undefined
	);
	const isMediaClip = $derived(primaryItem?.type === 'video' || primaryItem?.type === 'audio');
	/** Audio actions need sound: audio clips, or video that still carries its audio. */
	const hasSound = $derived(
		primaryItem?.type === 'audio' ||
			(primaryItem?.type === 'video' &&
				!primaryItem.audioDetached &&
				Boolean(primaryMedia?.hasAudio || primaryMedia?.audioCodec))
	);
	const transcriptionPendingSet = $derived(new Set(transcriptionPendingItemIds));
	const hasTranscriptCaptions = $derived(
		primaryItem
			? timelineStore.items.some(
					(item) =>
						item.captionSource?.type === 'transcript' &&
						item.captionSource.clipId === primaryItem.id
				)
			: false
	);
	const canManageCaptions = $derived(
		Boolean(
			primaryItem &&
			isMediaClip &&
			primaryItem.mediaId &&
			primaryItem.isReversed !== true &&
			!isTrackEffectivelyLocked(primaryItem.trackId, timelineStore.tracks) &&
			(primaryItem.type !== 'audio' ||
				!timelineStore.items.some(
					(item) =>
						item.type === 'video' &&
						item.mediaId === primaryItem.mediaId &&
						item.linkedGroupId !== undefined &&
						item.linkedGroupId === primaryItem.linkedGroupId
				))
		)
	);
	const canExtractSubtitles = $derived(
		canManageCaptions && primaryMedia !== undefined && canExtractEmbeddedSubtitles(primaryMedia)
	);
	const items = $derived(
		itemIds
			.map((id) => timelineStore.itemById.get(id))
			.filter((item): item is TimelineItem => item !== undefined)
	);
	const soundItemCount = $derived(syncableClipCount(itemIds));
	const mediaItemIds = $derived(
		items.filter((item) => item.type === 'video' || item.type === 'audio').map((item) => item.id)
	);
	const voiceText = $derived(
		primaryItem?.type === 'text' ? getTextItemPlainText(primaryItem).trim() : ''
	);
	const gradeSourceItem = $derived(items.find((item) => hasColorGrade(item.effects)));
	const gradeTargetItemIds = $derived(
		items.filter((item) => item.type !== 'audio').map((item) => item.id)
	);
	const canPasteGrade = $derived(
		Boolean(colorPreviewStore.gradeClipboard?.length) && gradeTargetItemIds.length > 0
	);
	const itemsEditable = $derived(
		items.some((item) => !isTrackEffectivelyLocked(item.trackId, timelineStore.tracks))
	);
	const itemsAllEditable = $derived(
		items.length > 0 &&
			items.every((item) => !isTrackEffectivelyLocked(item.trackId, timelineStore.tracks))
	);
	const mediaItemsEditable = $derived(
		items.some(
			(item) =>
				(item.type === 'video' || item.type === 'audio') &&
				!isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)
		)
	);
	const enhance = $derived(primaryItem ? clipEnhanceAvailability(primaryItem.id) : null);
	const canEnhance = $derived(
		Boolean(enhance && (enhance.voice || enhance.video) && mediaItemsEditable)
	);
	/** Standalone audio, such as a music bed: not the sound of a video clip. */
	const isMusicClip = $derived(
		primaryItem?.type === 'audio' &&
			!timelineStore.items.some(
				(item) =>
					item.type === 'video' &&
					item.linkedGroupId !== undefined &&
					item.linkedGroupId === primaryItem.linkedGroupId
			)
	);
	const joinableNeighbors = $derived.by(() => {
		if (!primaryItem || isTrackEffectivelyLocked(primaryItem.trackId, timelineStore.tracks)) {
			return {};
		}
		return joinableItemNeighbors(timelineStore.items, primaryItem);
	});
	const crossfadeAvailable = $derived.by(() => {
		if (!primaryItem || isTrackEffectivelyLocked(primaryItem.trackId, timelineStore.tracks))
			return false;
		const next = (timelineStore.itemsByTrackId.get(primaryItem.trackId) ?? [])
			.filter((other) => other.from >= primaryItem.from + primaryItem.durationInFrames - 1)
			.toSorted((a, b) => a.from - b.from)[0];
		return Boolean(next);
	});
	const trimmable = $derived(
		primaryItem !== undefined &&
			['video', 'audio', 'image', 'composition'].includes(primaryItem.type)
	);

	function run(id: string, args: EditorCommandArguments = {}): void {
		void editorCommands.invoke(id, args);
	}

	/** Menus show the first bound shortcut only; alternates live in Keyboard shortcuts. */
	function key(...ids: EditorShortcutId[]): string {
		const binding = ids.map((id) => keyboardShortcuts.bindings[id]).find(Boolean);
		return binding ? formatShortcutBinding(binding) : '';
	}

	const multiple = $derived(items.length > 1);
	/** Fill frame and Keep whole video, for a selection of photos and videos. */
	const canReframe = $derived(reframeTargets(itemIds).length > 0);
	// Two menus side by side need about 512px; below that submenus render inline.
	const inlineSubmenus = $derived((innerWidth.current ?? 1280) < 640);
	/** A music bed that plays past the last frame of picture. */
	const audioTailIncludesClip = $derived(
		isMusicClip &&
			mediaItemsEditable &&
			(findAudioTail(
				timelineStore.items,
				timelineStore.tracks,
				timelineStore.fps
			)?.itemIds.includes(primaryId) ??
				false)
	);
	const hasAudioMenu = $derived(
		hasSound &&
			((primaryItem !== undefined && canDetachAudio(primaryItem)) ||
				mediaItemIds.length > 0 ||
				(isMusicClip && mediaItemsEditable))
	);
	const hasCaptionsMenu = $derived(
		primaryItem !== undefined && (canManageCaptions || captionConsolidationTarget !== null)
	);
	const cameraAngles = $derived(
		multiple ? [] : (groupOf(primaryItem)?.angles.filter((angle) => angle.picture) ?? [])
	);
	const canMakeMulticam = $derived(
		multiple &&
			new Set(
				items
					.filter((item) => item.type === 'video' || item.type === 'audio')
					.map((item) => item.mediaId)
			).size > 1 &&
			items.some((item) => item.type === 'video')
	);
	const editableVisualTargetIds = $derived(
		items
			.filter(
				(item) =>
					item.type !== 'audio' && !isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)
			)
			.map((item) => item.id)
	);
	const canMatchSelectedClips = $derived(editableVisualTargetIds.length >= 2);
	/** Logos: small, in a corner, for the whole video. */
	const pinnableIds = $derived(items.filter((item) => canPinPicture(item)).map((item) => item.id));
	const hasColorMenu = $derived(
		Boolean(gradeSourceItem) || canPasteGrade || editableVisualTargetIds.length > 0
	);
	const hasEnhanceMenu = $derived(primaryItem !== undefined && enhance !== null && canEnhance);
	const hasSubmenus = $derived(
		hasAudioMenu || hasCaptionsMenu || hasColorMenu || hasEnhanceMenu || !multiple
	);
</script>

<!-- Submenus open beside the menu; on narrow screens they render inline under a heading. -->
{#snippet submenu(label: string, content: Snippet)}
	{#if inlineSubmenus}
		<ContextMenu.Separator />
		<ContextMenu.Group>
			<ContextMenu.GroupHeading>{label}</ContextMenu.GroupHeading>
			{@render content()}
		</ContextMenu.Group>
	{:else}
		<ContextMenu.Sub>
			<ContextMenu.SubTrigger>{label}</ContextMenu.SubTrigger>
			<ContextMenu.SubContent class="video-editor-theme w-64">
				{@render content()}
			</ContextMenu.SubContent>
		</ContextMenu.Sub>
	{/if}
{/snippet}

{#snippet compoundItems()}
	{#if primaryItem?.compositionId && !multiple}
		{@const compositionId = primaryItem.compositionId}
		<ContextMenu.Item onclick={() => run('sequence.open', { compositionId })}>
			{m.video_editor_sequence_open()}
		</ContextMenu.Item>
		<ContextMenu.Item
			disabled={!itemsAllEditable}
			onclick={() => run('clip.dissolveCompound', { itemId: primaryId })}
		>
			{m.video_editor_dissolve_compound()}
		</ContextMenu.Item>
	{:else if primaryItem}
		<ContextMenu.Item
			disabled={!itemsAllEditable}
			onclick={() => run('clip.createCompound', { itemIds: items.map((item) => item.id) })}
		>
			{m.video_editor_create_compound()}
		</ContextMenu.Item>
	{/if}
	<ContextMenu.Item disabled={!itemsAllEditable} onclick={onrepeat}>
		{m.video_editor_repeat()}…
	</ContextMenu.Item>
	{#if canLinkSelection}
		<ContextMenu.Item onclick={() => run('clip.link', { itemIds })}>
			{m.video_editor_link_selected()}
		</ContextMenu.Item>
	{:else if canUnlinkSelection}
		<ContextMenu.Item onclick={() => run('clip.unlink', { itemIds })}>
			{m.video_editor_unlink_selected()}
		</ContextMenu.Item>
	{/if}
	{#if canJoinSelection}
		<ContextMenu.Item onclick={() => run('clip.join', { itemIds })}>
			{m.video_editor_join_selected()}
			<ContextMenu.Shortcut>{key('JOIN_ITEMS')}</ContextMenu.Shortcut>
		</ContextMenu.Item>
	{:else if !multiple}
		{#if joinableNeighbors.previous}
			{@const previous = joinableNeighbors.previous}
			<ContextMenu.Item onclick={() => run('clip.join', { itemIds: [previous.id, primaryId] })}>
				{m.video_editor_join_previous()}
			</ContextMenu.Item>
		{/if}
		{#if joinableNeighbors.next}
			{@const next = joinableNeighbors.next}
			<ContextMenu.Item onclick={() => run('clip.join', { itemIds: [primaryId, next.id] })}>
				{m.video_editor_join_next()}
			</ContextMenu.Item>
		{/if}
	{/if}
	{#if bentoAvailable}
		<ContextMenu.Item onclick={onopenbento}>{m.video_editor_bento_open()}…</ContextMenu.Item>
	{/if}
{/snippet}

{#snippet reframeItems()}
	<ContextMenu.Item onclick={() => run('clips.reframe', { mode: 'fill', itemIds })}>
		{m.video_editor_reframe_fill()}
	</ContextMenu.Item>
	<ContextMenu.Item onclick={() => run('clips.reframe', { mode: 'fit', itemIds })}>
		{m.video_editor_reframe_fit()}
	</ContextMenu.Item>
	<ContextMenu.Item onclick={() => run('clips.reframe', { mode: 'fit-blur', itemIds })}>
		{m.video_editor_reframe_fit_blur()}
	</ContextMenu.Item>
{/snippet}

{#if multiple}
	<ContextMenu.Group>
		<ContextMenu.GroupHeading>
			{m.video_editor_items_selected({ count: items.length })}
		</ContextMenu.GroupHeading>
		{#if soundItemCount > 1}
			<ContextMenu.Item onclick={() => run('clips.syncBySound', { itemIds })}>
				{m.video_editor_sync_by_sound()}
			</ContextMenu.Item>
		{/if}
		{#if canMakeMulticam}
			<ContextMenu.Item
				disabled={!itemsAllEditable}
				onclick={() => run('multicam.create', { itemIds: items.map((item) => item.id) })}
			>
				{m.video_editor_multicam_make()}
			</ContextMenu.Item>
		{/if}
		{@render compoundItems()}
		{#if canReframe}
			{@render reframeItems()}
		{/if}
	</ContextMenu.Group>
	<ContextMenu.Separator />
{/if}

<ContextMenu.Group>
	<ContextMenu.Item disabled={!itemsEditable} onclick={() => run('clipboard.cut', { itemIds })}>
		{m.common_cut()}
		<ContextMenu.Shortcut>{key('CUT')}</ContextMenu.Shortcut>
	</ContextMenu.Item>
	<ContextMenu.Item onclick={() => run('clipboard.copy', { itemIds })}>
		{m.common_copy()}
		<ContextMenu.Shortcut>{key('COPY')}</ContextMenu.Shortcut>
	</ContextMenu.Item>
	<ContextMenu.Item disabled={!itemClipboardStore.hasItems} onclick={() => run('clipboard.paste')}>
		{m.common_paste()}
		<ContextMenu.Shortcut>{key('PASTE')}</ContextMenu.Shortcut>
	</ContextMenu.Item>
	<ContextMenu.Item
		disabled={!itemsAllEditable}
		onclick={() =>
			run('clip.duplicate', {
				itemIds,
				includeLinked: timelineStore.linkedSelectionEnabled,
				placement: 'after'
			})}
	>
		{m.common_duplicate()}
	</ContextMenu.Item>
</ContextMenu.Group>

<ContextMenu.Separator />
<ContextMenu.Group>
	<ContextMenu.Item disabled={!itemsEditable} onclick={() => run('clip.split')}>
		{m.video_editor_split()}
		<ContextMenu.Shortcut>{key('SPLIT_AT_PLAYHEAD_ALT')}</ContextMenu.Shortcut>
	</ContextMenu.Item>
	{#if trimmable && primaryItem && !multiple}
		<ContextMenu.Item
			disabled={!canTrimItemToPlayhead(primaryItem.id, 'start')}
			onclick={() => run('clip.trimToPlayhead', { itemId: primaryItem.id, edge: 'start' })}
		>
			{m.video_editor_trim_start_playhead()}
		</ContextMenu.Item>
		<ContextMenu.Item
			disabled={!canTrimItemToPlayhead(primaryItem.id, 'end')}
			onclick={() => run('clip.trimToPlayhead', { itemId: primaryItem.id, edge: 'end' })}
		>
			{m.video_editor_trim_end_playhead()}
		</ContextMenu.Item>
	{/if}
	{#if primaryItem}
		<ContextMenu.Item
			disabled={!itemsAllEditable}
			data-clip-toggle-disabled
			onclick={() =>
				run('clip.toggleDisabled', {
					itemIds: items.map((item) => item.id),
					disabled: primaryItem?.disabled !== true
				})}
		>
			{primaryItem.disabled ? m.video_editor_inspector_enable() : m.video_editor_clip_disable()}
			<ContextMenu.Shortcut>{key('TOGGLE_CLIP_ENABLED')}</ContextMenu.Shortcut>
		</ContextMenu.Item>
	{/if}
	{#if (isMediaClip || primaryItem?.type === 'image') && !multiple}
		<ContextMenu.Item
			disabled={!itemsAllEditable}
			onclick={() => run('clip.replaceMedia', { itemId: primaryId })}
		>
			{m.video_editor_clip_replace_media()}
		</ContextMenu.Item>
	{/if}
	{#if isMediaClip}
		<ContextMenu.Item
			disabled={!mediaItemsEditable}
			onclick={() =>
				run('clip.reverse', { itemIds: mediaItemIds, reversed: primaryItem?.isReversed !== true })}
		>
			{primaryItem?.isReversed ? m.video_editor_menu_unreverse() : m.video_editor_clip_reverse()}
		</ContextMenu.Item>
	{/if}
	{#if primaryItem?.type === 'video' && !multiple}
		<ContextMenu.Item
			disabled={!canFreeze || freezeFramePending}
			onclick={() => run('clip.freezeFrame', { itemId: primaryId })}
		>
			{m.video_editor_freeze_frame()}
			<ContextMenu.Shortcut>{key('FREEZE_FRAME')}</ContextMenu.Shortcut>
		</ContextMenu.Item>
	{/if}
	{#if crossfadeAvailable && !multiple}
		<ContextMenu.Item onclick={() => run('transition.addCrossfade', { itemId: primaryId })}>
			{m.video_editor_crossfade()}
		</ContextMenu.Item>
	{/if}
	{#if clearableKeyframeCount > 0 || lockedAnimatedSelectionCount > 0}
		<ContextMenu.Item disabled={clearableKeyframeCount === 0} onclick={onclearkeyframes}>
			{m.video_editor_menu_clear_keyframes()}
			<ContextMenu.Shortcut>{key('CLEAR_KEYFRAMES')}</ContextMenu.Shortcut>
		</ContextMenu.Item>
	{/if}
	{#if primaryItem?.type === 'text' && voiceText && !multiple}
		<ContextMenu.Item
			onclick={() => run('text.createVoice', { itemId: primaryId, text: voiceText })}
		>
			{m.video_editor_text_create_voice()}
		</ContextMenu.Item>
	{/if}
</ContextMenu.Group>

{#if hasSubmenus && !inlineSubmenus}
	<ContextMenu.Separator />
{/if}
{#if cameraAngles.length > 0 && primaryItem}
	{#snippet cameraItems()}
		{#if primaryItem.type === 'video'}
			{#each cameraAngles as angle (angle.id)}
				{@const shown = primaryItem.multicam?.angleId === angle.id}
				<ContextMenu.Item
					disabled={!itemsAllEditable}
					aria-current={shown || undefined}
					onclick={() => run('multicam.switch', { itemId: primaryId, angle: angle.number })}
				>
					<span dir="auto">{angle.name}</span>
					{#if shown}<ThemeIcon role="check" class="ms-auto" />{/if}
				</ContextMenu.Item>
			{/each}
			<ContextMenu.Separator />
		{/if}
		<ContextMenu.Item
			disabled={!itemsAllEditable}
			onclick={() => run('multicam.flatten', { itemId: primaryId })}
		>
			{m.video_editor_multicam_flatten()}
		</ContextMenu.Item>
	{/snippet}
	{@render submenu(m.video_editor_multicam_cameras(), cameraItems)}
{/if}
{#if pinnableIds.length > 0}
	{#snippet cornerItems()}
		{#each PICTURE_CORNERS as corner (corner)}
			<ContextMenu.Item onclick={() => run('item.pinToCorner', { itemIds: pinnableIds, corner })}>
				{cornerLabel(corner)}
			</ContextMenu.Item>
		{/each}
	{/snippet}
	{@render submenu(m.video_editor_pin_picture(), cornerItems)}
{/if}
{#if hasAudioMenu}
	{#snippet audioItems()}
		{#if primaryItem && canDetachAudio(primaryItem)}
			<ContextMenu.Item onclick={() => run('clip.detachAudio', { itemId: primaryId })}>
				{m.video_editor_detach_audio()}
			</ContextMenu.Item>
		{/if}
		{#if mediaItemIds.length > 0}
			<ContextMenu.Item onclick={() => run('speech.openPanel', { itemIds: mediaItemIds })}>
				{m.video_editor_speech_edit()}
			</ContextMenu.Item>
		{/if}
		{#if audioTailIncludesClip}
			<ContextMenu.Item onclick={() => run('audio.trimToPicture')}>
				{m.video_editor_trim_audio_to_picture_command()}
			</ContextMenu.Item>
		{/if}
		{#if isMusicClip && mediaItemsEditable}
			<ContextMenu.Separator />
			<ContextMenu.Item onclick={() => run('music.detectBeats', { itemId: primaryId })}>
				{m.video_editor_beats_detect()}
			</ContextMenu.Item>
			<ContextMenu.Item onclick={() => run('music.cutOnBeats', { itemId: primaryId })}>
				{m.video_editor_beats_cut()}
			</ContextMenu.Item>
			<ContextMenu.Item onclick={() => run('music.syncToBeats', { itemId: primaryId })}>
				{m.video_editor_beats_sync()}
			</ContextMenu.Item>
		{/if}
	{/snippet}
	{@render submenu(m.common_audio(), audioItems)}
{/if}
{#if hasCaptionsMenu && primaryItem}
	{#snippet captionItems()}
		{#if canManageCaptions}
			<ContextMenu.Item
				disabled={transcriptionPendingSet.has(primaryItem.id)}
				onclick={() =>
					run('speech.transcribe', {
						itemIds: [primaryItem.id],
						captions: true,
						force: hasTranscriptCaptions
					})}
			>
				{transcriptionPendingSet.has(primaryItem.id)
					? m.video_editor_captions_updating()
					: hasTranscriptCaptions
						? m.video_editor_captions_regenerate()
						: m.video_editor_captions_generate()}
			</ContextMenu.Item>
		{/if}
		{#if canExtractSubtitles}
			<ContextMenu.Item onclick={() => run('clip.extractSubtitles', { itemId: primaryItem.id })}>
				{m.video_editor_extract_embedded_subtitles()}
			</ContextMenu.Item>
		{/if}
		{#if captionConsolidationTarget}
			<ContextMenu.Item onclick={onconsolidatecaptions}>
				{m.video_editor_consolidate_captions()}
			</ContextMenu.Item>
		{/if}
	{/snippet}
	{@render submenu(m.video_editor_speech_captions(), captionItems)}
{/if}
{#if hasColorMenu}
	{#snippet colorItems()}
		{#if gradeSourceItem}
			{@const source = gradeSourceItem}
			<ContextMenu.Item onclick={() => run('grade.copy', { itemId: source.id })}>
				{m.video_editor_color_copy_grade()}
			</ContextMenu.Item>
		{/if}
		{#if canPasteGrade}
			<ContextMenu.Item onclick={() => run('grade.paste', { itemIds: gradeTargetItemIds })}>
				{m.video_editor_color_paste_grade()}
			</ContextMenu.Item>
		{/if}
		{#if editableVisualTargetIds.length > 0}
			<ContextMenu.Item onclick={() => run('color.auto', { itemIds: editableVisualTargetIds })}>
				{m.video_editor_color_tool_auto_balance()}
			</ContextMenu.Item>
		{/if}
		{#if canMatchSelectedClips}
			<ContextMenu.Item
				onclick={() =>
					run('color.match', {
						reference: editableVisualTargetIds[0]!,
						itemIds: editableVisualTargetIds.slice(1)
					})}
			>
				{m.video_editor_color_match_to_first()}
			</ContextMenu.Item>
		{/if}
	{/snippet}
	{@render submenu(m.image_editor_color(), colorItems)}
{/if}
{#if hasEnhanceMenu && enhance}
	{#snippet enhanceItems()}
		{#if enhance.voice}
			<ContextMenu.Item onclick={() => run('clip.cleanVoice', { itemIds: mediaItemIds })}>
				{m.video_editor_enhance_clean_voice()}
			</ContextMenu.Item>
			<ContextMenu.Item onclick={() => run('clip.removeNoise', { itemIds: mediaItemIds })}>
				{m.video_editor_enhance_remove_noise()}
			</ContextMenu.Item>
		{/if}
		{#if enhance.video}
			<ContextMenu.Item
				disabled={sceneScanPending}
				onclick={() => run('clip.splitScenes', { itemId: primaryId })}
			>
				{m.video_editor_enhance_split_scenes()}
			</ContextMenu.Item>
			<ContextMenu.Item
				disabled={!enhance.upscale || enhance.busy}
				reason={enhance.upscale ? undefined : m.video_editor_media_upscale_too_large()}
				onclick={() => run('clip.upscale', { itemIds: [primaryId] })}
			>
				{m.video_editor_enhance_upscale()}
			</ContextMenu.Item>
			<ContextMenu.Item
				disabled={!enhance.smoothMotion || enhance.busy}
				reason={enhance.smoothMotion ? undefined : m.video_editor_media_interpolate_unknown_fps()}
				onclick={() => run('clip.smoothMotion', { itemIds: [primaryId] })}
			>
				{m.video_editor_enhance_smooth_motion()}
			</ContextMenu.Item>
		{/if}
	{/snippet}
	{@render submenu(m.video_editor_enhance(), enhanceItems)}
{/if}
{#if !multiple}
	{#snippet arrangeItems()}
		{@render compoundItems()}
	{/snippet}
	{@render submenu(m.video_editor_menu_arrange(), arrangeItems)}
{/if}

<ContextMenu.Separator />
<ContextMenu.Group>
	<ContextMenu.Item
		variant="destructive"
		disabled={!itemsEditable}
		onclick={() => run('clip.delete')}
	>
		{m.common_delete()}
		<ContextMenu.Shortcut>{key('DELETE_SELECTED')}</ContextMenu.Shortcut>
	</ContextMenu.Item>
	<ContextMenu.Item
		variant="destructive"
		disabled={!itemsEditable}
		onclick={() => run('clip.rippleDelete')}
	>
		{m.video_editor_ripple_delete()}
		<ContextMenu.Shortcut>{key('RIPPLE_DELETE')}</ContextMenu.Shortcut>
	</ContextMenu.Item>
</ContextMenu.Group>
