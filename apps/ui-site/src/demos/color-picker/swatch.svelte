<script lang="ts">
	import ColorPicker from '@openpost/ui/components/color-picker';

	const brandColors = [
		{ id: 'orange', name: 'Tram orange', value: '#c2571a' },
		{ id: 'blue', name: 'Tile blue', value: '#1f5f8b' },
		{ id: 'paper', name: 'Paper', value: '#f4ecdf' }
	];
	let color = $state('#1f5f8b');
</script>

<ColorPicker
	variant="swatch"
	label="Text color"
	value={color}
	{brandColors}
	recentColors={['#2f6b4f', '#e4b23a']}
	onChange={(value) => (color = value)}
/>
<span class="text-sm font-medium">Text color</span>
