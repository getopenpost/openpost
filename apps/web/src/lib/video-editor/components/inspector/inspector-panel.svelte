<!--
	The right-hand inspector: header, Edit and Animate tabs, and the Edit tab
	rendered from the section manifest (`inspectorSections`). Essentials are
	open, More sections start collapsed with a summary, Advanced is one drawer.
	With nothing selected it shows the project summary and "Change format…".
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Section } from '#lib/components/editor-density/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import { transcriptionService } from '#lib/video-editor/transcript/transcription-service.svelte.ts';
	import {
		foldLinkedSelection,
		inspectorAudioTarget,
		inspectorOffersEnhanceVoice,
		inspectorSections,
		type InspectorSection
	} from '#lib/video-editor/inspector/inspector-sections.ts';
	import {
		inspectorView,
		type InspectorTab
	} from '#lib/video-editor/inspector/inspector-view.svelte.ts';
	import EditInspectorTabs from '../edit-inspector-tabs.svelte';
	import EqWindowHost from '../audio-eq/eq-window-host.svelte';
	import AudioEffectsPanel from '../audio-effects-panel.svelte';
	import AudioDuckingPanel from '../audio-ducking-panel.svelte';
	import BackgroundPropertiesPanel from '../background-properties-panel.svelte';
	import CompositionControlOverrides from '../composition-control-overrides.svelte';
	import CornerPinPropertiesPanel from '../corner-pin-properties-panel.svelte';
	import LottiePropertiesPanel from '../lottie-properties-panel.svelte';
	import CaptionStyleControls from '../speech/caption-style-controls.svelte';
	import TimerProperties from '../timer-properties.svelte';
	import AnimatedImagePlaybackSection from '../animated-image-playback-section.svelte';
	import AnchorSection from './anchor-section.svelte';
	import AppearanceSection from './appearance-section.svelte';
	import CameraRow from './camera-row.svelte';
	import AudioSection from './audio-section.svelte';
	import FocusSection from './focus-section.svelte';
	import CursorSection from './cursor-section.svelte';
	import StabilizeSection from './stabilize-section.svelte';
	import FollowSection from './follow-section.svelte';
	import HideSection from './hide-section.svelte';
	import CropSection from './crop-section.svelte';
	import EffectsSection from './effects-section.svelte';
	import EqSection from './eq-section.svelte';
	import FadeShapesSection from './fade-shapes-section.svelte';
	import FrameSection from './frame-section.svelte';
	import InspectorEmpty from './inspector-empty.svelte';
	import InspectorHeader from './inspector-header.svelte';
	import MaskSection from './mask-section.svelte';
	import NoiseReductionSection from './noise-reduction-section.svelte';
	import ParentSection from './parent-section.svelte';
	import PitchSection from './pitch-section.svelte';
	import ShapeSection from './shape-section.svelte';
	import SpeedSection from './speed-section.svelte';
	import TextBoxSection from './text-box-section.svelte';
	import TextSection from './text-section.svelte';

	let {
		itemId,
		itemIds,
		hasTransition = false,
		onedit,
		oncreatevoice,
		onbrowsetextstyles,
		headerEnd,
		heading,
		status,
		transitionProperties,
		animate,
		class: className = ''
	}: {
		itemId: string | null;
		itemIds: readonly string[];
		/** A transition is selected; `transitionProperties` renders its properties. */
		hasTransition?: boolean;
		onedit: () => void;
		oncreatevoice?: (itemId: string, text: string) => void;
		onbrowsetextstyles?: () => void;
		/** Layout controls at the end of the header row (collapse the column). */
		headerEnd?: Snippet;
		/** Header row content when no clip is selected (transition or project). */
		heading?: Snippet;
		/** Background task status shown under the tabs. */
		status?: Snippet;
		transitionProperties?: Snippet;
		/** Animate tab content for the selection. */
		animate?: Snippet;
		class?: string;
	} = $props();

	const MOTION_TYPES = new Set([
		'video',
		'image',
		'lottie',
		'text',
		'subtitle',
		'shape',
		'composition'
	]);

	const rawPrimary = $derived(itemId ? timelineStore.itemById.get(itemId) : undefined);
	// A linked audio companion folds into its picture, so a linked pair reads as one clip.
	const folded = $derived.by(() => {
		const ids = itemIds.length > 0 ? itemIds : itemId ? [itemId] : [];
		const items = [...new Set(ids)]
			.map((id) => timelineStore.itemById.get(id))
			.filter((item): item is TimelineItem => item !== undefined);
		return rawPrimary ? foldLinkedSelection(rawPrimary, items) : { primary: undefined, items };
	});
	const primary = $derived(folded.primary);
	const selected = $derived(folded.items);

	function hasAudio(item: TimelineItem): boolean {
		return item.mediaId ? mediaPool.get(item.mediaId)?.hasAudio !== false : true;
	}

	function isSpeech(item: TimelineItem): boolean {
		if (item.type === 'video') return true;
		const media = item.mediaId ? mediaPool.get(item.mediaId) : undefined;
		if (media?.tags.some((tag) => tag === 'voiceover' || tag === 'recorded')) return true;
		return item.mediaId
			? transcriptionService.sourceTranscriptStatus(item.mediaId) === 'ready'
			: false;
	}

	let lastSections: InspectorSection[] = [];
	function sameSections(
		left: readonly InspectorSection[],
		right: readonly InspectorSection[]
	): boolean {
		if (left.length !== right.length) return false;
		for (let i = 0; i < left.length; i++) {
			const a = left[i]!;
			const b = right[i]!;
			if (a.id !== b.id || a.tier !== b.tier || a.targetIds.length !== b.targetIds.length) {
				return false;
			}
			for (let j = 0; j < a.targetIds.length; j++) {
				if (a.targetIds[j] !== b.targetIds[j]) return false;
			}
		}
		return true;
	}

	const sections = $derived.by(() => {
		if (!primary) {
			lastSections = [];
			return lastSections;
		}
		// Only subscribe to all sequence items when a selected clip can resolve a linked companion.
		const needsLinkedLookup =
			Boolean(primary.linkedGroupId) || selected.some((item) => Boolean(item.linkedGroupId));
		const next = inspectorSections(primary, {
			items: selected,
			sequenceItems: needsLinkedLookup ? timelineStore.items : [],
			captureKind: (i) => (i.mediaId ? mediaPool.get(i.mediaId)?.capture?.kind : undefined),
			hasAudio
		});
		if (sameSections(lastSections, next)) return lastSections;
		lastSections = next;
		return next;
	});
	const visibleSections = $derived(sections.filter((section) => section.tier !== 'advanced'));
	const advancedSections = $derived(sections.filter((section) => section.tier === 'advanced'));

	function targets(section: InspectorSection): TimelineItem[] {
		return section.targetIds
			.map((id) => timelineStore.itemById.get(id))
			.filter((item): item is TimelineItem => item !== undefined);
	}

	const tabs = $derived.by<InspectorTab[]>(() => {
		if (!primary) return [];
		const next: InspectorTab[] = ['edit'];
		if (animate && MOTION_TYPES.has(primary.type)) next.push('animate');
		return next;
	});
	const activeTab = $derived(tabs.includes(inspectorView.tab) ? inspectorView.tab : 'edit');

	function revealKey(section: InspectorSection): string {
		const reveal = inspectorView.reveal;
		return reveal?.id === section.id ? `${section.id}:${reveal.serial}` : section.id;
	}

	function scrollIntoView(node: HTMLElement, id: string) {
		if (inspectorView.reveal?.id === id) node.scrollIntoView({ block: 'nearest' });
	}

	function resetScroll(node: HTMLElement, initialKey: string) {
		let lastKey = initialKey;
		return {
			update(nextKey: string) {
				if (nextKey === lastKey) return;
				lastKey = nextKey;
				if (node.scrollTop !== 0) node.scrollTop = 0;
			}
		};
	}
</script>

{#snippet sectionBody(section: InspectorSection, defaultOpen: boolean)}
	{@const items = targets(section)}
	{#if items.length > 0 && primary}
		{#if section.id === 'frame'}
			<FrameSection {items} {defaultOpen} {onedit} />
		{:else if section.id === 'appearance'}
			<AppearanceSection {items} {defaultOpen} {onedit} />
		{:else if section.id === 'anchor'}
			<AnchorSection {items} {defaultOpen} {onedit} />
		{:else if section.id === 'parent'}
			<ParentSection {items} {defaultOpen} {onedit} />
		{:else if section.id === 'audio'}
			<AudioSection
				{items}
				{defaultOpen}
				offerEnhanceVoice={inspectorOffersEnhanceVoice(items, isSpeech)}
				{onedit}
			/>
		{:else if section.id === 'pitch'}
			<PitchSection {items} {defaultOpen} {onedit} />
		{:else if section.id === 'eq'}
			<EqSection {items} {defaultOpen} {onedit} />
		{:else if section.id === 'audio-effects'}
			<AudioEffectsPanel
				{items}
				primaryId={inspectorAudioTarget(primary, {
					sequenceItems: primary.linkedGroupId ? timelineStore.items : [],
					hasAudio
				})?.id ?? items[0]!.id}
				{defaultOpen}
				{onedit}
			/>
		{:else if section.id === 'noise-reduction'}
			<NoiseReductionSection {items} {defaultOpen} {onedit} />
		{:else if section.id === 'ducking'}
			<AudioDuckingPanel {items} {defaultOpen} {onedit} />
		{:else if section.id === 'fade-shapes'}
			<FadeShapesSection {items} {defaultOpen} {onedit} />
		{:else if section.id === 'focus'}<FocusSection
				item={items[0]}
				defaultOpen={inspectorView.reveal?.id === 'focus'}
			/>
		{:else if section.id === 'cursor'}<CursorSection
				item={items[0]}
				defaultOpen={inspectorView.reveal?.id === 'cursor'}
			/>
		{:else if section.id === 'stabilize'}
			<StabilizeSection {items} defaultOpen={inspectorView.reveal?.id === 'stabilize'} {onedit} />
		{:else if section.id === 'follow'}
			<FollowSection item={items[0]} defaultOpen={inspectorView.reveal?.id === 'follow'} {onedit} />
		{:else if section.id === 'hide'}
			<HideSection item={items[0]} defaultOpen={inspectorView.reveal?.id === 'hide'} {onedit} />
		{:else if section.id === 'crop'}
			<CropSection {items} {defaultOpen} {onedit} />
		{:else if section.id === 'speed'}
			<SpeedSection {items} primaryId={primary.id} {defaultOpen} {onedit} />
		{:else if section.id === 'effects'}
			<EffectsSection {items} primaryId={primary.id} {defaultOpen} {onedit} />
		{:else if section.id === 'text'}
			<TextSection
				{items}
				primaryId={primary.id}
				{defaultOpen}
				{onedit}
				{oncreatevoice}
				{onbrowsetextstyles}
			/>
		{:else if section.id === 'text-box'}
			<TextBoxSection {items} variant="box" {defaultOpen} {onedit} />
		{:else if section.id === 'text-layout'}
			<TextBoxSection {items} variant="layout" {defaultOpen} {onedit} />
		{:else if section.id === 'shape'}
			<ShapeSection {items} {defaultOpen} {onedit} />
		{:else if section.id === 'mask'}
			<MaskSection {items} {defaultOpen} {onedit} />
		{:else if section.id === 'animated-image'}
			<AnimatedImagePlaybackSection {items} {defaultOpen} {onedit} />
		{:else if section.id === 'corner-pin'}
			<CornerPinPropertiesPanel item={primary} {defaultOpen} {onedit} />
		{:else if section.id === 'background'}
			<BackgroundPropertiesPanel item={primary} {defaultOpen} {onedit} />
		{:else if section.id === 'lottie'}
			<LottiePropertiesPanel item={primary} {defaultOpen} {onedit} />
		{:else if section.id === 'timer'}
			<TimerProperties item={primary} {defaultOpen} {onedit} />
		{:else if section.id === 'composition'}
			<CompositionControlOverrides item={primary} {defaultOpen} {onedit} />
		{:else if section.id === 'captions'}
			<Section id="inspector.captions" label={m.video_editor_caption_style()} {defaultOpen}>
				<CaptionStyleControls layers={[primary]} variant="inspector" {onedit} />
			</Section>
		{/if}
	{/if}
{/snippet}

<div class="flex min-h-0 flex-1 flex-col {className}" style:contain="layout style" data-inspector>
	<div
		class="flex h-8 shrink-0 items-center gap-1 border-b border-[var(--video-editor-border)] ps-2 pe-1 [@media(pointer:coarse)]:h-11"
	>
		<div class="min-w-0 flex-1">
			{#if primary && !hasTransition}
				<InspectorHeader items={selected} {primary} {onedit} />
			{:else if heading}
				{@render heading()}
			{/if}
		</div>
		{#if headerEnd}{@render headerEnd()}{/if}
	</div>

	{#if tabs.length > 1 && !hasTransition}
		<EditInspectorTabs {tabs} bind:value={() => activeTab, (tab) => (inspectorView.tab = tab)} />
	{/if}
	{#if status}{@render status()}{/if}

	<div
		class="min-h-0 flex-1 overflow-y-auto"
		style:contain="strict"
		use:resetScroll={`${activeTab}:${primary?.type ?? 'none'}`}
	>
		{#if hasTransition && transitionProperties}
			<div class="p-2">{@render transitionProperties()}</div>
		{:else if primary && activeTab === 'animate' && animate}
			<div class="flex flex-col pb-4">{@render animate()}</div>
		{:else if primary}
			<div class="flex flex-col pb-4" role="group" aria-label={m.video_editor_clip_properties()}>
				{#if selected.length > 1}
					<p class="px-2.5 py-1.5 text-xs text-[var(--video-editor-muted)]" role="status">
						{m.video_editor_inspector_shared_settings({ count: selected.length })}
					</p>
				{/if}
				{#if selected.length === 1 && primary.multicam}<CameraRow item={primary} />{/if}
				{#each visibleSections as section (revealKey(section))}
					<div
						use:scrollIntoView={section.id}
						data-inspector-section={section.id}
						data-tier={section.tier}
					>
						{@render sectionBody(section, section.tier === 'essential')}
					</div>
				{/each}
				{#if advancedSections.length > 0}
					<Section id="inspector.advanced" label={m.common_advanced()} defaultOpen={false}>
						<div class="flex flex-col">
							{#each advancedSections as section (section.id)}
								<div data-inspector-section={section.id} data-tier="advanced">
									{@render sectionBody(section, false)}
								</div>
							{/each}
						</div>
					</Section>
				{/if}
			</div>
		{:else}
			<div class="p-2"><InspectorEmpty {onedit} /></div>
		{/if}
	</div>
	<EqWindowHost {onedit} />
</div>
