<script lang="ts">
	import type { ColorScope } from '#lib/video-editor/effects/scope-cpu-renderer.ts';

	const LUMA_GUIDES = [0, 25, 50, 75, 100] as const;
	const PARADE_CHANNELS = [
		{ label: 'R', left: '16.666%', color: 'var(--video-editor-scope-red)' },
		{ label: 'G', left: '50%', color: 'var(--video-editor-scope-green)' },
		{ label: 'B', left: '83.333%', color: 'var(--video-editor-scope-blue)' }
	] as const;
	const VECTOR_TARGETS = [
		{ label: 'R', x: 39, y: 16 },
		{ label: 'Mg', x: 66, y: 18 },
		{ label: 'B', x: 78, y: 55 },
		{ label: 'Cy', x: 61, y: 84 },
		{ label: 'G', x: 35, y: 78 },
		{ label: 'Yl', x: 22, y: 45 }
	] as const;

	let { scope }: { scope: ColorScope } = $props();
</script>

{#if scope === 'vectorscope'}
	<svg
		aria-hidden="true"
		data-scope-overlay="vectorscope"
		class="pointer-events-none absolute inset-0 size-full"
		preserveAspectRatio="xMidYMid meet"
		viewBox="0 0 100 100"
	>
		<circle cx="50" cy="50" r="45" fill="none" style:stroke="var(--video-editor-scope-grid)" />
		<circle
			cx="50"
			cy="50"
			r="30"
			fill="none"
			stroke-opacity="0.75"
			style:stroke="var(--video-editor-scope-grid)"
		/>
		<circle
			cx="50"
			cy="50"
			r="15"
			fill="none"
			stroke-opacity="0.5"
			style:stroke="var(--video-editor-scope-grid)"
		/>
		<path
			d="M50 5 V95 M5 50 H95"
			stroke-width="0.8"
			style:stroke="var(--video-editor-scope-grid)"
		/>
		<path d="M50 50 L36 15" stroke-width="1.2" style:stroke="var(--video-editor-scope-skin)" />
		<text
			x="33"
			y="13"
			style:fill="var(--video-editor-scope-skin)"
			font-size="4"
			font-family="monospace"
			text-anchor="end"
		>
			skin
		</text>
		{#each VECTOR_TARGETS as target (target.label)}
			<g>
				<rect
					x={target.x - 3}
					y={target.y - 3}
					width="6"
					height="6"
					fill="none"
					stroke-opacity="0.5"
					style:stroke="var(--video-editor-scope-label)"
					stroke-width="0.8"
				/>
				<text
					x={target.x}
					y={target.y - 4.5}
					style:fill="var(--video-editor-scope-label)"
					font-size="4"
					font-family="monospace"
					text-anchor="middle"
				>
					{target.label}
				</text>
			</g>
		{/each}
	</svg>
{:else}
	<div aria-hidden="true" data-scope-overlay={scope} class="pointer-events-none absolute inset-0">
		{#each LUMA_GUIDES as level (level)}
			<div
				class="absolute start-0 end-0 border-t border-[var(--video-editor-scope-grid)]"
				style:top={level === 0 ? 'calc(100% - 1px)' : `${100 - level}%`}
			>
				<span
					class="absolute start-1 rounded-sm bg-[color-mix(in_oklch,var(--video-editor-scope-bg)_75%,transparent)] px-1 font-mono text-[9px] leading-4 text-[var(--video-editor-scope-label)]"
					style:transform={level === 100
						? 'translateY(0)'
						: level === 0
							? 'translateY(-100%)'
							: 'translateY(-50%)'}
				>
					{level}
				</span>
			</div>
		{/each}

		{#if scope === 'histogram'}
			<span
				class="absolute start-1 bottom-1 font-mono text-[9px] text-[var(--video-editor-scope-label)]"
				>0</span
			>
			<span
				class="absolute end-1 bottom-1 font-mono text-[9px] text-[var(--video-editor-scope-label)]"
				>255</span
			>
		{/if}

		{#if scope === 'parade'}
			<div
				class="absolute start-1/3 top-0 bottom-0 border-s border-[var(--video-editor-scope-grid)]"
			></div>
			<div
				class="absolute end-1/3 top-0 bottom-0 border-s border-[var(--video-editor-scope-grid)]"
			></div>
			{#each PARADE_CHANNELS as channel (channel.label)}
				<span
					class="absolute top-1 -translate-x-1/2 rounded-sm bg-[color-mix(in_oklch,var(--video-editor-scope-bg)_75%,transparent)] px-1 font-mono text-[10px] leading-4"
					style:left={channel.left}
					style:color={channel.color}
				>
					{channel.label}
				</span>
			{/each}
		{/if}
	</div>
{/if}
