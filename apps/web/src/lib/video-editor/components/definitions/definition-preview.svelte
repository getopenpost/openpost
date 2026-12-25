<!-- Plays an unsaved transition or effect on the selected cut, or on a sample pair. -->
<script lang="ts">
	import { untrack } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '@openpost/ui/components/button';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { EditorSlider } from '#lib/components/editor-density/index.ts';
	import {
		definitionPainter,
		type DefinitionPainter
	} from '#lib/video-editor/definitions/sheet.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import { selectedCutPictures } from './selected-cut';

	let {
		reference,
		revision,
		isEffect
	}: { reference: string | null; revision: number; isEffect: boolean } = $props();

	const HEIGHT = 270;
	const SECONDS = 2;
	const width = Math.max(
		90,
		Math.min(640, Math.round((HEIGHT * sequenceStore.activeWidth) / sequenceStore.activeHeight))
	);
	const pictures = selectedCutPictures(untrack(() => isEffect));
	const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

	let canvas = $state<HTMLCanvasElement>();
	let painter = $state.raw<DefinitionPainter | null>(null);
	let playing = $state(!reduced);
	let progress = $state(0.5);

	$effect(() => {
		void revision;
		const wanted = reference;
		if (!wanted) return;
		let current: DefinitionPainter | null = null;
		let stale = false;
		void pictures
			.then((pair) => definitionPainter(wanted, { width, height: HEIGHT }, pair ?? undefined))
			.then((made) => {
				if (stale) return made.dispose();
				current = made;
				painter = made;
			})
			.catch(() => (painter = null));
		return () => {
			stale = true;
			current?.dispose();
		};
	});

	$effect(() => {
		const context = canvas?.getContext('2d');
		if (!painter || !context) return;
		const picture = painter.paint(progress);
		context.clearRect(0, 0, width, HEIGHT);
		context.drawImage(picture, 0, 0);
	});

	$effect(() => {
		if (!playing || !painter) return;
		let last = performance.now();
		let request = requestAnimationFrame(function tick(now) {
			progress = (progress + (now - last) / 1000 / SECONDS) % 1;
			last = now;
			request = requestAnimationFrame(tick);
		});
		return () => cancelAnimationFrame(request);
	});
</script>

<div class="flex min-w-0 flex-col gap-2">
	<canvas
		bind:this={canvas}
		{width}
		height={HEIGHT}
		class="max-h-[45dvh] w-full rounded-md bg-black object-contain"
		aria-label={m.compose_preview()}
	></canvas>
	<div class="flex items-center gap-2" dir="ltr">
		<Button
			type="button"
			size="icon-sm"
			variant="ghost"
			class="[@media(pointer:coarse)]:size-11"
			aria-label={playing ? m.video_editor_pause() : m.video_editor_play()}
			onclick={() => (playing = !playing)}
		>
			<ProtectedIcon icon={playing ? 'pause' : 'play'} class="size-3.5" />
		</Button>
		<div class="min-w-0 flex-1">
			<EditorSlider
				label={m.video_editor_property_position()}
				value={progress}
				min={0}
				max={1}
				step={0.01}
				oninput={(value: number) => {
					playing = false;
					progress = value;
				}}
				oncommit={(value: number) => (progress = value)}
			/>
		</div>
	</div>
</div>
