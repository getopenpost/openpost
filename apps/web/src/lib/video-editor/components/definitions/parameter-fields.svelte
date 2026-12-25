<!-- The settings found in the code; a value changed here becomes the starting value. -->
<script lang="ts">
	import {
		ColorRow,
		NumberControl,
		SelectRow,
		SwitchRow
	} from '#lib/components/editor-density/index.ts';
	import { parameterLabel } from '#lib/video-editor/definitions/parameters.ts';
	import type { DefinitionParameter } from '#lib/video-editor/definitions/types.ts';

	let {
		parameters,
		onchange
	}: {
		parameters: readonly DefinitionParameter[];
		onchange: (parameter: DefinitionParameter) => void;
	} = $props();
</script>

{#each parameters as parameter (parameter.name)}
	{@const label = parameterLabel(parameter)}
	{#if parameter.type === 'number'}
		<NumberControl
			{label}
			value={parameter.default}
			min={parameter.min}
			max={parameter.max}
			step={parameter.step ?? 0.01}
			oncommit={(value) => onchange({ ...parameter, default: value })}
		/>
	{:else if parameter.type === 'color'}
		<ColorRow
			{label}
			value={parameter.default}
			oncommit={(value) => onchange({ ...parameter, default: value })}
		/>
	{:else if parameter.type === 'choice'}
		<SelectRow
			{label}
			value={parameter.default}
			options={parameter.options.map((option) => ({
				value: option.value,
				label: option.label ?? option.value
			}))}
			onchange={(value) => onchange({ ...parameter, default: value })}
		/>
	{:else if parameter.type === 'switch'}
		<SwitchRow
			{label}
			checked={parameter.default}
			onchange={(value) => onchange({ ...parameter, default: value })}
		/>
	{:else}
		{#each ['x', 'y'] as const as axis (axis)}
			<NumberControl
				label={`${label} ${axis.toUpperCase()}`}
				value={parameter.default[axis]}
				min={parameter.min ?? 0}
				max={parameter.max ?? 1}
				step={0.01}
				oncommit={(value) =>
					onchange({ ...parameter, default: { ...parameter.default, [axis]: value } })}
			/>
		{/each}
	{/if}
{/each}
