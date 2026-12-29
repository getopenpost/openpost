<script lang="ts">
	import AlignCenter from '@lucide/svelte/icons/text-align-center';
	import AlignEnd from '@lucide/svelte/icons/text-align-end';
	import AlignStart from '@lucide/svelte/icons/text-align-start';
	import {
		ColorRow,
		NumberControl,
		Section,
		SegmentedRow,
		SelectRow,
		SwitchRow
	} from '@openpost/web/lib/components/editor-density/index.ts';
	import { loadBundledFontStylesheet } from '@openpost/web/lib/themes/bundled-fonts.ts';

	const fonts = ['Geist', 'Manrope', 'DM Sans', 'Playfair Display', 'Bebas Neue'];
	const normal = { font: 'Playfair Display Variable', size: 32, align: 'start', color: '#ffffff' };
	const families = fonts.map((label) => ({
		value: label === 'Bebas Neue' ? label : `${label} Variable`,
		label
	}));

	let text = $state({ ...normal });
	let picture = $state({ brightness: 80, blur: 0, mirror: false });

	$effect(() => {
		void loadBundledFontStylesheet(text.font).catch(() => undefined);
	});
</script>

{#snippet start()}<AlignStart class="size-3.5" />{/snippet}
{#snippet center()}<AlignCenter class="size-3.5" />{/snippet}
{#snippet end()}<AlignEnd class="size-3.5" />{/snippet}

<div class="flex min-w-60 flex-wrap items-start justify-center gap-6">
	<div class="relative aspect-4/5 w-70 max-w-full overflow-hidden rounded-lg">
		<img
			src="/samples/clay.webp"
			alt="Two cups on a workbench"
			class="size-full object-cover"
			style:filter="brightness({picture.brightness}%) blur({picture.blur}px)"
			style:scale={picture.mirror ? '-1 1' : undefined}
		/>
		<p
			class="absolute inset-x-5 bottom-5 leading-tight font-semibold"
			style:font-family={text.font}
			style:font-size="{text.size}px"
			style:text-align={text.align}
			style:color={text.color}
		>
			Clay night, every Tuesday
		</p>
	</div>

	<div
		class="video-editor-theme w-70 max-w-full overflow-hidden rounded-lg border border-border bg-card"
	>
		<Section id="demo.text" label="Text" class="border-t-0">
			<div class="px-2.5">
				<SelectRow
					label="Font"
					value={text.font}
					options={families}
					defaultValue={normal.font}
					onchange={(font) => (text.font = font)}
				/>
				<NumberControl
					label="Size"
					value={text.size}
					min={16}
					max={56}
					unit="px"
					defaultValue={normal.size}
					oninput={(size) => (text.size = size)}
					oncommit={(size) => (text.size = size)}
				/>
				<SegmentedRow
					label="Align"
					value={text.align}
					options={[
						{ value: 'start', label: 'Start', icon: start },
						{ value: 'center', label: 'Center', icon: center },
						{ value: 'end', label: 'End', icon: end }
					]}
					defaultValue={normal.align}
					onchange={(align) => (text.align = align)}
				/>
				<ColorRow
					label="Color"
					value={text.color}
					defaultValue={normal.color}
					oninput={(color) => (text.color = color)}
					oncommit={(color) => (text.color = color)}
				/>
			</div>
		</Section>
		<Section id="demo.picture" label="Picture" summary="Brightness {picture.brightness}%">
			<div class="px-2.5">
				<NumberControl
					label="Brightness"
					value={picture.brightness}
					min={0}
					max={200}
					unit="%"
					defaultValue={100}
					oninput={(brightness) => (picture.brightness = brightness)}
					oncommit={(brightness) => (picture.brightness = brightness)}
				/>
				<NumberControl
					label="Blur"
					value={picture.blur}
					min={0}
					max={20}
					unit="px"
					defaultValue={0}
					oninput={(blur) => (picture.blur = blur)}
					oncommit={(blur) => (picture.blur = blur)}
				/>
				<SwitchRow
					label="Mirror"
					checked={picture.mirror}
					onchange={(mirror) => (picture.mirror = mirror)}
				/>
			</div>
		</Section>
	</div>
</div>
