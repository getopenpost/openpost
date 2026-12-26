<script lang="ts">
	import ColorPicker from '@openpost/ui/components/color-picker';

	let color = $state('#c2571a');
</script>

<div class="w-full max-w-xs">
	<ColorPicker label="Brand color" value={color} onChange={(value) => (color = value)} />
</div>
