<!-- The shape, its movement and what is drawn with it. -->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import {
		ColorRow,
		ControlRow,
		Disclosure,
		NumberControl,
		SegmentedRow,
		SelectRow,
		SwitchRow
	} from '#lib/components/editor-density/index.ts';
	import { OUTLINES } from '#lib/video-editor/definitions/examples.ts';
	import SegmentedControl from '#lib/components/editor-density/segmented-control.svelte';
	import type { DefinitionDraft } from '#lib/video-editor/definitions/store.svelte.ts';
	import type { ShapeKeyframe } from '#lib/video-editor/definitions/types.ts';
	import type { NamedEasing } from '#lib/video-editor/project/types.ts';
	import { NAMED_EASINGS } from '#lib/video-editor/timeline/easing.ts';
	import { easingLabel } from '../keyframe-editor/easing-labels';

	type Outline = keyof typeof OUTLINES;
	type ShapeDraft = Extract<DefinitionDraft, { kind: 'shape-transition' }>;

	let {
		draft,
		onchange,
		onfailure
	}: {
		draft: ShapeDraft;
		onchange: (draft: ShapeDraft) => void;
		onfailure: (cause: unknown) => void;
	} = $props();

	const outlines: { value: Outline; label: string; icon: Snippet }[] = [
		{ value: 'circle', label: m.common_circle(), icon: circle },
		{ value: 'star', label: m.video_editor_shape_primitive_star(), icon: star },
		{ value: 'heart', label: m.video_editor_shape_primitive_heart(), icon: heart },
		{ value: 'diamond', label: m.common_diamond(), icon: diamond }
	];

	let selected = $state(0);
	let picker = $state<HTMLInputElement | null>(null);
	let loading = $state(false);

	const key = $derived(draft.keyframes[Math.min(selected, draft.keyframes.length - 1)]!);
	const drawn = $derived(draft.shape.type === 'path' ? draft.shape.paths.join('\n') : null);
	const outline = $derived(outlines.find(({ value }) => OUTLINES[value] === drawn)?.value ?? null);
	const percent = (at: number) => `${Math.round(at * 100)}%`;

	function change(patch: Partial<ShapeDraft>): void {
		onchange({ ...draft, ...patch });
	}

	function changeKey(patch: Partial<ShapeKeyframe>): void {
		const next = { ...key, ...patch };
		const keyframes = draft.keyframes
			.map((entry) => (entry === key ? next : entry))
			.toSorted((left, right) => left.at - right.at);
		selected = keyframes.indexOf(next);
		change({ keyframes });
	}

	/** A new key halfway to the next one, on the way between both. */
	function addKey(): void {
		const index = draft.keyframes.indexOf(key);
		const other = draft.keyframes[index + 1] ?? draft.keyframes[index - 1];
		const middle = (a: number, b: number) => (a + b) / 2;
		const added: ShapeKeyframe = other
			? {
					at: middle(key.at, other.at),
					x: middle(key.x, other.x),
					y: middle(key.y, other.y),
					scale: middle(key.scale, other.scale),
					rotation: middle(key.rotation, other.rotation)
				}
			: { ...key, at: key.at < 1 ? 1 : 0 };
		const keyframes = [...draft.keyframes, added].toSorted((left, right) => left.at - right.at);
		selected = keyframes.indexOf(added);
		change({ keyframes });
	}

	function removeKey(): void {
		const keyframes = draft.keyframes.filter((entry) => entry !== key);
		selected = Math.max(0, selected - 1);
		change({ keyframes });
	}

	async function load(file: File | undefined): Promise<void> {
		if (!file) return;
		loading = true;
		try {
			const [{ svgOutlines, svgPicture }, { bakeImageBlob, bakeMatteBlob }] = await Promise.all([
				import('#lib/video-editor/definitions/svg-shape.ts'),
				import('#lib/video-editor/definitions/media.ts')
			]);
			if (file.type.startsWith('video/'))
				change({ shape: { type: 'matte', matte: await bakeMatteBlob(file), channel: 'luma' } });
			else if (file.type === 'image/svg+xml') {
				const text = await file.text();
				change({
					shape: svgOutlines(text) ?? {
						type: 'image',
						image: await bakeImageBlob(await svgPicture(text)),
						channel: 'alpha'
					}
				});
			} else
				change({ shape: { type: 'image', image: await bakeImageBlob(file), channel: 'alpha' } });
		} catch (cause) {
			onfailure(cause);
		} finally {
			loading = false;
		}
	}
</script>

{#snippet picture(path: string)}
	<svg viewBox="0 0 100 100" class="size-3.5 fill-current" aria-hidden="true">
		<path d={path} />
	</svg>
{/snippet}
{#snippet circle()}{@render picture(OUTLINES.circle)}{/snippet}
{#snippet star()}{@render picture(OUTLINES.star)}{/snippet}
{#snippet heart()}{@render picture(OUTLINES.heart)}{/snippet}
{#snippet diamond()}{@render picture(OUTLINES.diamond)}{/snippet}

<div class="flex flex-col gap-1">
	<!-- Four touch targets need the room other rows keep for keyframe and reset. -->
	<ControlRow
		label={m.image_editor_shape_kind()}
		affordances={false}
		fieldsMinWidth="11.5rem"
		class="pe-14 [@media(pointer:coarse)]:pe-0"
	>
		<SegmentedControl
			label={m.image_editor_shape_kind()}
			value={outline}
			options={outlines}
			onchange={(value) =>
				change({ shape: { type: 'path', paths: [OUTLINES[value]], viewBox: [0, 0, 100, 100] } })}
		/>
	</ControlRow>
	<div class="flex items-center gap-2">
		<Button
			type="button"
			size="sm"
			variant="outline"
			disabled={loading}
			onclick={() => picker?.click()}
		>
			{m.video_editor_definition_choose_file()}
		</Button>
		<Input
			bind:ref={picker}
			type="file"
			class="hidden"
			accept=".svg,image/*,video/*"
			onchange={(event) => {
				void load(event.currentTarget.files?.[0]);
				event.currentTarget.value = '';
			}}
		/>
		<span class="text-xs text-muted-foreground">{m.video_editor_definition_file_kinds()}</span>
	</div>
	{#if draft.shape.type === 'path'}
		{@const shape = draft.shape}
		<Disclosure
			label={m.video_editor_definition_svg_path()}
			summary={`${shape.viewBox[2]} × ${shape.viewBox[3]}`}
		>
			<Textarea
				class="min-h-16 font-mono text-xs md:text-xs"
				dir="ltr"
				spellcheck={false}
				aria-label={m.video_editor_definition_svg_path()}
				value={shape.paths.join('\n')}
				oninput={(event) =>
					change({
						shape: {
							...shape,
							paths: event.currentTarget.value.split('\n').filter((path) => path.trim())
						}
					})}
			/>
		</Disclosure>
	{:else}
		{@const shape = draft.shape}
		<SegmentedRow
			label={m.video_editor_definition_shape_from()}
			value={shape.channel}
			options={[
				{ value: 'alpha', label: m.common_opacity() },
				{ value: 'luma', label: m.common_brightness() }
			]}
			onchange={(channel) => change({ shape: { ...shape, channel } })}
		/>
		<SwitchRow
			label={m.video_editor_gpu_param_invert()}
			checked={shape.invert ?? false}
			onchange={(invert) => change({ shape: { ...shape, invert } })}
		/>
	{/if}
	<SegmentedRow
		label={m.video_editor_definition_reveal()}
		value={draft.reveal}
		options={[
			{ value: 'inside', label: m.image_editor_border_inside() },
			{ value: 'behind', label: m.video_editor_definition_reveal_behind() }
		]}
		onchange={(reveal) => change({ reveal })}
	/>
	<NumberControl
		label={m.video_editor_property_softness()}
		value={draft.softness}
		defaultValue={0}
		min={0}
		max={0.25}
		step={0.005}
		oncommit={(softness) => change({ softness })}
	/>
	<SwitchRow
		label={m.video_editor_definition_visible()}
		checked={Boolean(draft.object)}
		onchange={(on) => change({ object: on ? { color: '#f97316', strokeWidth: 4 } : undefined })}
	/>
	{#if draft.object}
		{@const object = draft.object}
		<ColorRow
			label={m.video_editor_marker_color()}
			value={object.color ?? '#ffffff'}
			oncommit={(color) => change({ object: { ...object, color } })}
		/>
		{#if draft.shape.type === 'path'}
			<NumberControl
				label={m.video_editor_gpu_param_outline()}
				value={object.strokeWidth ?? 0}
				defaultValue={0}
				min={0}
				max={50}
				step={1}
				oncommit={(width) => change({ object: { ...object, strokeWidth: width || undefined } })}
			/>
		{/if}
	{/if}
</div>

<fieldset class="flex min-w-0 flex-col gap-1 border-t border-border pt-2">
	<legend class="sr-only">{m.common_motion()}</legend>
	<div class="flex flex-wrap items-center gap-1" role="group" aria-label={m.common_motion()}>
		{#each draft.keyframes as entry, index (index)}
			<Button
				type="button"
				size="xs"
				variant={entry === key ? 'secondary' : 'ghost'}
				class="tabular-nums [@media(pointer:coarse)]:min-h-11"
				aria-pressed={entry === key}
				onclick={() => (selected = index)}
			>
				{percent(entry.at)}
			</Button>
		{/each}
		<Button
			type="button"
			size="xs"
			variant="ghost"
			class="[@media(pointer:coarse)]:min-h-11"
			disabled={draft.keyframes.length >= 60}
			onclick={addKey}
		>
			{m.video_editor_keyframe_command_add()}
		</Button>
		{#if draft.keyframes.length > 1}
			<Button
				type="button"
				size="xs"
				variant="ghost"
				class="[@media(pointer:coarse)]:min-h-11"
				onclick={removeKey}
			>
				{m.common_remove()}
			</Button>
		{/if}
	</div>
	<NumberControl
		label={m.video_editor_property_position()}
		value={key.at * 100}
		min={0}
		max={100}
		step={1}
		unit="%"
		oncommit={(value) => changeKey({ at: value / 100 })}
	/>
	<NumberControl
		label="X"
		value={key.x * 100}
		min={-100}
		max={200}
		step={1}
		unit="%"
		oncommit={(value) => changeKey({ x: value / 100 })}
	/>
	<NumberControl
		label="Y"
		value={key.y * 100}
		min={-100}
		max={200}
		step={1}
		unit="%"
		oncommit={(value) => changeKey({ y: value / 100 })}
	/>
	<NumberControl
		label={m.common_scale()}
		value={key.scale * 100}
		min={0}
		max={1000}
		step={1}
		unit="%"
		oncommit={(value) => changeKey({ scale: value / 100 })}
	/>
	<NumberControl
		label={m.common_rotation()}
		value={key.rotation}
		min={-1080}
		max={1080}
		step={1}
		unit="°"
		oncommit={(rotation) => changeKey({ rotation })}
	/>
	<SelectRow
		label={m.common_easing()}
		value={key.easing ?? 'linear'}
		options={NAMED_EASINGS.map(({ id }) => ({ value: id, label: easingLabel(id) }))}
		onchange={(easing) => changeKey({ easing: easing as NamedEasing })}
	/>
</fieldset>
