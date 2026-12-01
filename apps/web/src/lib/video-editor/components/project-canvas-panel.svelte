<script lang="ts">
	/**
	 * Inspector panel with nothing selected: the active sequence's canvas format
	 * (the shared ProjectFormatPicker) and background colour. Changes apply at
	 * once through `updateActiveCanvas`, one undoable command each. When the
	 * canvas changes shape, one inline choice reframes every photo and video:
	 * Fill frame or Keep whole video.
	 */
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import ColorPicker from '#lib/components/color-picker.svelte';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { TRANSPARENT_SEQUENCE_BACKGROUND } from '#lib/video-editor/sequences/sequence-actions.ts';
	import {
		activeCanvas,
		DEFAULT_CANVAS_BACKGROUND,
		updateActiveCanvas
	} from '#lib/video-editor/project/active-canvas.ts';
	import ProjectFormatPicker from './project-format-picker.svelte';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { reframeTargets, type ReframeMode } from '#lib/video-editor/timeline/actions/reframe.ts';

	let { onedit }: { onedit: () => void } = $props();

	const id = $props.id();
	const canvas = $derived(editorSession.project ? activeCanvas() : null);
	// Nested sequences are transparent by default so the tracks below show through.
	const defaultBackground = $derived(
		canvas?.sequenceId ? TRANSPARENT_SEQUENCE_BACKGROUND : DEFAULT_CANVAS_BACKGROUND
	);
	const background = $derived(canvas?.backgroundColor ?? defaultBackground);

	// Offered after the canvas changes shape, until the person chooses or edits again.
	let reframeOffer = $state(false);

	function apply(patch: Parameters<typeof updateActiveCanvas>[0]): void {
		const before = canvas ? canvas.width / canvas.height : null;
		if (!updateActiveCanvas(patch)) return;
		onedit();
		const after = canvas ? canvas.width / canvas.height : null;
		reframeOffer =
			before !== null &&
			after !== null &&
			Math.abs(before - after) > 0.01 &&
			reframeTargets().length > 0;
	}

	function reframe(mode: ReframeMode): void {
		reframeOffer = false;
		void editorCommands.invoke('clips.reframe', { mode });
	}

	function commitBackground(color: string): void {
		if (color.toLowerCase() !== background.toLowerCase()) apply({ backgroundColor: color });
	}

	function commitHex(input: HTMLInputElement): void {
		if (/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(input.value)) commitBackground(input.value);
		input.value = background;
	}
</script>

{#if canvas}
	<section aria-labelledby={`${id}-title`} class="grid gap-3">
		<h2 id={`${id}-title`} class="text-sm font-semibold">
			{canvas.sequenceId
				? m.video_editor_sequence_canvas_settings()
				: m.video_editor_project_canvas_settings()}
		</h2>

		<ProjectFormatPicker
			value={{ width: canvas.width, height: canvas.height, fps: canvas.fps }}
			showFps={false}
			compact
			minimumWidth={canvas.minimumWidth}
			minimumHeight={canvas.minimumHeight}
			onchange={(next) => apply({ width: next.width, height: next.height })}
		/>

		{#if reframeOffer}
			<div
				class="grid gap-2 rounded-lg border border-[var(--video-editor-border)] p-2.5"
				role="group"
				aria-label={m.video_editor_reframe_prompt()}
				data-reframe-offer
			>
				<p class="text-xs text-[var(--video-editor-text)]">{m.video_editor_reframe_prompt()}</p>
				<div class="flex flex-wrap gap-1.5">
					<Button size="sm" variant="outline" onclick={() => reframe('fill')}>
						{m.video_editor_reframe_fill()}
					</Button>
					<Button size="sm" variant="outline" onclick={() => reframe('fit')}>
						{m.video_editor_reframe_fit()}
					</Button>
					<Button size="sm" variant="outline" onclick={() => reframe('fit-blur')}>
						{m.video_editor_reframe_fit_blur()}
					</Button>
					<Button size="sm" variant="ghost" onclick={() => (reframeOffer = false)}>
						{m.video_editor_reframe_keep()}
					</Button>
				</div>
			</div>
		{/if}

		<div class="grid gap-1 border-t border-[var(--video-editor-border)] pt-3">
			<label for={`${id}-background`} class="text-xs font-medium">
				{m.video_editor_project_canvas_background()}
			</label>
			<div class="flex items-center gap-2">
				<ColorPicker
					label={m.video_editor_project_canvas_background_color()}
					value={background}
					variant="swatch"
					live={false}
					onChange={commitBackground}
				/>
				<Input
					id={`${id}-background`}
					type="text"
					class="min-w-0 flex-1 font-mono uppercase"
					value={background}
					pattern="#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?"
					maxlength={9}
					aria-label={m.video_editor_project_canvas_background_hex()}
					onblur={(event) => commitHex(event.currentTarget)}
					onkeydown={(event) => {
						if (event.key === 'Enter') event.currentTarget.blur();
						if (event.key === 'Escape') {
							event.currentTarget.value = background;
							event.currentTarget.blur();
						}
					}}
				/>
				<Tip label={m.video_editor_project_canvas_background_reset()}>
					{#snippet trigger(props)}
						<Button
							{...props}
							type="button"
							variant="ghost"
							size="icon"
							class="shrink-0"
							aria-label={m.video_editor_project_canvas_background_reset()}
							onclick={() => commitBackground(defaultBackground)}
						>
							<ThemeIcon role="undo" class="size-3.5" />
						</Button>
					{/snippet}
				</Tip>
			</div>
		</div>
	</section>
{/if}
