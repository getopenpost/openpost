<script lang="ts">
	import { setMode } from 'mode-watcher';
	import { applyThemeTextFont, themeFontWeights } from '@openpost/ui/themes/builder';
	import {
		THEME_CANVAS_TREATMENTS,
		THEME_TYPOGRAPHY_ROLE_KEYS,
		type ThemeCanvasTreatment,
		type ThemeCornerTokens,
		type ThemeManifest,
		type ThemeShellTokens,
		type ThemeSpacingTokens,
		type ThemeTypographyRole,
		type ThemeTypographyRoleTokens
	} from '@openpost/ui/themes/contracts';
	import { draft } from '#lib/theme/draft.svelte.ts';
	import { worn } from '#lib/theme/worn.svelte.ts';
	import Choices from './choices.svelte';
	import ColorRow from './color-row.svelte';
	import { COLOR_GROUPS, rowsWith } from './colors.ts';
	import { fontOptions } from './fonts.ts';
	import { panel } from './panel.svelte.ts';
	import Pick from './pick.svelte';
	import Range from './range.svelte';
	import RecipeRow from './recipe-row.svelte';
	import { RECIPES } from './recipes.ts';
	import Row from './row.svelte';
	import {
		TEXT_SIZES,
		inEveryScheme,
		pixels,
		rem,
		shadowOf,
		speedOf,
		textSize,
		withShadow,
		withSpeed
	} from './scheme.ts';
	import Section from './section.svelte';

	const theme = $derived(draft.theme);
	const scheme = $derived(theme.schemes[worn.scheme]!);
	const about = $derived(panel.component);
	const aboutRecipes = $derived(RECIPES.filter(({ recipe }) => about?.recipes?.includes(recipe)));
	const aboutColors = $derived(rowsWith(about?.colors ?? []));

	let role = $state<ThemeTypographyRole>('title');
	const type = $derived(scheme.typography[role]);
	const roles = THEME_TYPOGRAPHY_ROLE_KEYS.map((id) => ({ id, name: TEXT_SIZES[id].label }));
	const weightNames: Record<number, string> = {
		100: 'Thin',
		200: 'Extra light',
		300: 'Light',
		400: 'Regular',
		500: 'Medium',
		600: 'Semibold',
		700: 'Bold',
		800: 'Extra bold',
		900: 'Black'
	};
	const weights = $derived(
		themeFontWeights(theme, type.family).map((weight) => ({
			id: `${weight}`,
			name: weightNames[weight] ?? `${weight}`
		}))
	);
	const canvasNames: Record<ThemeCanvasTreatment, string> = {
		plain: 'None',
		paper: 'Soft top',
		playful: 'Bubbles',
		garden: 'Glow',
		study: 'Ruled paper',
		tactile: 'Fine grain',
		precision: 'Grid'
	};

	const withText = (from: ThemeManifest, tokens: Partial<ThemeTypographyRoleTokens>) =>
		inEveryScheme(from, ({ typography }) => ({
			typography: { ...typography, [role]: { ...typography[role], ...tokens } }
		}));
	const withShape = (from: ThemeManifest, tokens: Partial<ThemeCornerTokens>) =>
		inEveryScheme(from, ({ shape }) => ({ shape: { ...shape, ...tokens } }));
	const withSpacing = (from: ThemeManifest, tokens: Partial<ThemeSpacingTokens>) =>
		inEveryScheme(from, ({ spacing }) => ({ spacing: { ...spacing, ...tokens } }));
	const withShell = (from: ThemeManifest, tokens: Partial<ThemeShellTokens>) =>
		inEveryScheme(from, ({ shell }) => ({ shell: { ...shell, ...tokens } }));
	const hundredths = (value: number) => (value === 0 ? '0' : value.toFixed(2));
</script>

{#if about && (aboutRecipes.length > 0 || aboutColors.length > 0)}
	<Section title={about.name} open>
		{#each aboutRecipes as row (row.recipe)}<RecipeRow {row} />{/each}
		{#each aboutColors as row (row.label)}<ColorRow {row} />{/each}
	</Section>
{/if}

<Section title="Colors" open={!about}>
	{#if theme.supportedSchemes.length > 1}
		<Choices
			label="Mode"
			class="mb-2"
			value={worn.scheme}
			options={[
				{ id: 'light', name: 'Light' },
				{ id: 'dark', name: 'Dark' }
			]}
			onchoose={setMode}
		/>
	{/if}
	{#each COLOR_GROUPS as group (group.title)}
		<h4 class="pt-3 text-xs font-medium text-muted-foreground first:pt-0">{group.title}</h4>
		{#each group.rows as row (row.label)}<ColorRow {row} />{/each}
	{/each}
</Section>

<Section title="Text">
	<Row label="Kind">
		<Pick
			label="Kind of text"
			class="w-44"
			value={role}
			options={roles}
			onchoose={(id) => (role = id)}
		/>
	</Row>
	<Row label="Font">
		<Pick
			label="Font"
			class="w-44"
			value={type.family}
			options={fontOptions()}
			onchoose={(family) => draft.change(applyThemeTextFont(theme, role, family))}
		/>
	</Row>
	<Row label="Weight">
		<Pick
			label="Weight"
			class="w-44"
			value={`${type.weight}`}
			options={weights}
			onchoose={(weight) => draft.change(withText(theme, { weight: Number(weight) }))}
		/>
	</Row>
	<Range
		label="Size"
		value={pixels(type.size)}
		min={TEXT_SIZES[role].min}
		max={TEXT_SIZES[role].max}
		change={(from, size) => withText(from, { size: textSize(role, size) })}
	/>
	<Range
		label="Line height"
		value={Number(type.lineHeight)}
		min={1}
		max={2}
		step={0.05}
		format={(value) => value.toFixed(2)}
		change={(from, value) => withText(from, { lineHeight: value.toFixed(2) })}
	/>
	<Range
		label="Letter spacing"
		value={Number.parseFloat(type.tracking)}
		min={-0.04}
		max={0.12}
		step={0.01}
		format={hundredths}
		change={(from, value) => withText(from, { tracking: `${value.toFixed(2)}em` })}
	/>
</Section>

<Section title="Shape and size">
	<Range
		label="Button corners"
		value={pixels(scheme.shape.radiusMd)}
		min={0}
		max={24}
		change={(from, value) =>
			withShape(from, {
				radius: rem(value),
				radiusMd: rem(value),
				radiusSm: rem(Math.round(value * 0.75))
			})}
	/>
	<Range
		label="Card corners"
		value={pixels(scheme.shape.radiusLg)}
		min={0}
		max={32}
		change={(from, value) => withShape(from, { radiusLg: rem(value) })}
	/>
	<Range
		label="Picture corners"
		value={pixels(scheme.shape.radiusMedia)}
		min={0}
		max={32}
		change={(from, value) => withShape(from, { radiusMedia: rem(value) })}
	/>
	<Range
		label="Line width"
		value={pixels(scheme.shape.borderWidth)}
		min={1}
		max={4}
		change={(from, value) => withShape(from, { borderWidth: `${value}px` })}
	/>
	<Row label="Lines">
		<Choices
			label="Lines"
			value={scheme.shape.borderStyle}
			options={[
				{ id: 'solid', name: 'Solid' },
				{ id: 'dashed', name: 'Dashed' }
			]}
			class="w-44"
			onchoose={(borderStyle) => draft.change(withShape(theme, { borderStyle }))}
		/>
	</Row>
	<Range
		label="Button height"
		value={pixels(scheme.spacing.controlHeight)}
		min={36}
		max={48}
		change={(from, value) =>
			withSpacing(from, {
				controlHeight: rem(value),
				compactControlHeight: rem(Math.max(32, value - 4))
			})}
	/>
	<Range
		label="Sidebar width"
		value={pixels(scheme.shell.sidebarWidth)}
		min={192}
		max={320}
		step={8}
		change={(from, value) => withShell(from, { sidebarWidth: rem(value) })}
	/>
	<Range
		label="Page width"
		value={pixels(scheme.shell.contentMaxWidth)}
		min={800}
		max={1600}
		step={16}
		change={(from, value) => withShell(from, { contentMaxWidth: rem(value) })}
	/>
</Section>

<Section title="Components">
	{#each RECIPES as row (row.recipe)}<RecipeRow {row} />{/each}
</Section>

<Section title="Depth and motion">
	<Row label="Shadows">
		<Choices
			label="Shadows"
			value={shadowOf(scheme)}
			options={[
				{ id: 'none', name: 'None' },
				{ id: 'soft', name: 'Soft' },
				{ id: 'deep', name: 'Deep' }
			]}
			class="w-52"
			onchoose={(id) => draft.change(withShadow(theme, id))}
		/>
	</Row>
	<Row label="Motion">
		<Choices
			label="Motion"
			value={speedOf(scheme)}
			options={[
				{ id: 'off', name: 'Off' },
				{ id: 'quick', name: 'Quick' },
				{ id: 'normal', name: 'Normal' },
				{ id: 'slow', name: 'Slow' }
			]}
			class="w-60"
			onchoose={(id) => draft.change(withSpeed(theme, id))}
		/>
	</Row>
	<Row label="Page texture">
		<Pick
			label="Page texture"
			class="w-44"
			value={scheme.shell.canvasTreatment}
			options={THEME_CANVAS_TREATMENTS.map((id) => ({ id, name: canvasNames[id] }))}
			onchoose={(canvasTreatment) => draft.change(withShell(theme, { canvasTreatment }))}
		/>
	</Row>
</Section>
