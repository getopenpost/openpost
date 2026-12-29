<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import Magnifier from '@openpost/ui/components/editor-color-magnifier';

	let image = $state.raw<ImageData>();
	let active = $state(false);
	let photo: HTMLImageElement = $state()!;
	let x = $state(120);
	let y = $state(80);
	const color = $derived.by(() => {
		if (!image) return '';
		const offset = 4 * (y * image.width + x);
		return (
			'#' +
			[...image.data.slice(offset, offset + 3)]
				.map((value) => value.toString(16).padStart(2, '0'))
				.join('')
		);
	});

	function read() {
		const canvas = document.createElement('canvas');
		canvas.width = 240;
		canvas.height = 160;
		const context = canvas.getContext('2d');
		if (!context) return;
		context.drawImage(photo, 0, 0, canvas.width, canvas.height);
		image = context.getImageData(0, 0, canvas.width, canvas.height);
	}

	function point(event: PointerEvent | MouseEvent) {
		const rect = photo.getBoundingClientRect();
		x = Math.max(0, Math.min(239, Math.floor((240 * (event.clientX - rect.x)) / rect.width)));
		y = Math.max(0, Math.min(159, Math.floor((160 * (event.clientY - rect.y)) / rect.height)));
	}

	const steps = new Map([
		['ArrowLeft', [-1, 0]],
		['ArrowRight', [1, 0]],
		['ArrowUp', [0, -1]],
		['ArrowDown', [0, 1]]
	]);

	function move(event: KeyboardEvent) {
		if (event.key === 'Escape') active = false;
		const step = steps.get(event.key);
		if (!active || !step) return;
		event.preventDefault();
		x = Math.max(0, Math.min(239, x + step[0]));
		y = Math.max(0, Math.min(159, y + step[1]));
	}
</script>

<div dir="ltr" class="grid w-full max-w-60 gap-2">
	<Button
		variant="ghost"
		multiline
		class="overflow-hidden p-0"
		aria-label="Sample photo color"
		aria-pressed={active}
		onclick={(event) => {
			if (event.detail) point(event);
			active = !active;
		}}
		onpointermove={(event) => {
			if (active) point(event);
		}}
		onkeydown={move}
		onblur={() => (active = false)}
	>
		<img bind:this={photo} src="/samples/cup.webp" alt="Green cup" class="w-full" onload={read} />
	</Button>
	<output class="text-center font-mono text-xs">{color.toUpperCase()}</output>
	{#if image && active}
		{@const rect = photo.getBoundingClientRect()}
		<Magnifier
			{image}
			pixelX={x}
			pixelY={y}
			{color}
			clientX={rect.x + (rect.width * x) / image.width}
			clientY={rect.y + (rect.height * y) / image.height}
		/>
	{/if}
</div>
