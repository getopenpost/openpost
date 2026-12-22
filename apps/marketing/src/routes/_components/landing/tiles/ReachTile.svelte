<script lang="ts">
	import { AreaChart } from '@openpost/ui/components/dither';
	import { ditherWipe } from '../../motion/dither-wipe';
	import Tile from './Tile.svelte';

	// Sample account: a quiet month with one post that travels.
	const threads = [
		120, 180, 150, 210, 260, 230, 310, 280, 360, 420, 390, 520, 1480, 2140, 1690, 1210, 980, 860,
		910, 840, 1020, 1180, 1090, 1260
	];
	const linkedin = [
		80, 90, 140, 130, 170, 220, 190, 240, 260, 230, 310, 340, 420, 510, 620, 690, 640, 720, 780,
		740, 830, 910, 880, 960
	];
	const data = threads.map((value, index) => ({
		day: `Aug ${index + 1}`,
		threads: value,
		linkedin: linkedin[index]
	}));
</script>

<Tile
	id="tile-reach"
	title="See what lands."
	text="Views, reach, and engagement, where the network reports them."
	href="https://openpo.st/docs/guides/analytics"
	link="Explore analytics"
	tone="ink"
>
	<div class="chart dark" data-agent-exclude use:ditherWipe={{ duration: 1400 }}>
		<AreaChart
			{data}
			x="day"
			series={[
				{ label: 'Threads', value: 'threads', color: '#ff7a1f' },
				{ label: 'LinkedIn', value: 'linkedin', color: '#5b9af0' }
			]}
			height={250}
			level={0.9}
			cell={3}
			fill="gradient"
			bloom="low"
			axes={false}
			legend={false}
			ariaLabel="Sample data: daily views on Threads and LinkedIn"
		/>
	</div>
	<p class="note">Sample data</p>
</Tile>

<style>
	.chart {
		position: absolute;
		inset: auto 0 0;
	}
	.note {
		position: absolute;
		inset: auto auto 6rem clamp(1.25rem, 2.4vw, 2rem);
		font-size: 0.8125rem;
		opacity: 0.8;
		pointer-events: none;
	}
	@media (scripting: none) {
		.note {
			display: none;
		}
	}
</style>
