<script lang="ts">
	import { setMode } from 'mode-watcher';
	import { applyThemeTextFont, themeFontWeights } from '@openpost/ui/themes/builder';
	import {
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
	import { LOOKS } from './recipes.ts';
	import Row from './row.svelte';
	import {
		inEveryScheme,
		pixels,
		rem,
		shadowOf,
		speedOf,
		withShadow,
		withSpeed
	} from './scheme.ts';
	import Section from './section.svelte';

	const theme = $derived(draft.theme);
	const scheme = $derived(theme.schemes[worn.scheme]!);
	const about = $derived(panel.component);
	const aboutLooks = $derived(
		LOOKS.filter(({ recipes }) => recipes.some((recipe) => about?.recipes?.includes(recipe)))
	);
	const aboutColors = $derived(rowsWith(about?.colors ?? []));

	const title = $derived(scheme.typography.title);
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
		themeFontWeights(theme, title.family).map((weight) => ({
			id: `${weight}`,
			name: weightNames[weight] ?? `${weight}`
		}))
	);
	const textures: { id: ThemeCanvasTreatment; name: string }[] = [
		{ id: 'plain', name: 'None' },
		{ id: 'tactile', name: 'Dots' },
		{ id: 'precision', name: 'Grid' },
		{ id: 'garden', name: 'Glow' }
	];
	const texture = $derived(
		textures.find(({ id }) => id === scheme.shell.canvasTreatment)?.id ?? 'plain'
	);

	const withText = (
		from: ThemeManifest,
		role: ThemeTypographyRole,
		tokens: Partial<ThemeTypographyRoleTokens>
	) =>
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

{#if about && (aboutLooks.length > 0 || aboutColors.length > 0)}
	<Section title={about.name} open>
		{#each aboutLooks as look (look.label)}<RecipeRow {look} />{/each}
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
	<Row label="Title weight">
		<Pick
			label="Title weight"
			class="w-44"
			value={`${title.weight}`}
			options={weights}
			onchoose={(weight) => draft.change(withText(theme, 'title', { weight: Number(weight) }))}
		/>
	</Row>
	<Row label="Code font">
		<Pick
			label="Code font"
			class="w-44"
			value={scheme.typography.code.family}
			options={fontOptions()}
			onchoose={(family) => draft.change(applyThemeTextFont(theme, 'code', family))}
		/>
	</Row>
	<Range
		label="Title spacing"
		value={Number.parseFloat(title.tracking)}
		min={-0.04}
		max={0.12}
		step={0.01}
		format={hundredths}
		change={(from, value) => withText(from, 'title', { tracking: `${value.toFixed(2)}em` })}
	/>
	<Range
		label="Text spacing"
		value={Number.parseFloat(scheme.typography.body.tracking)}
		min={-0.04}
		max={0.12}
		step={0.01}
		format={hundredths}
		change={(from, value) => withText(from, 'body', { tracking: `${value.toFixed(2)}em` })}
	/>
</Section>

<Section title="Shape and size">
	<Range
		label="Corners"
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
		label="Dialogs and menus"
		value={pixels(scheme.shape.radiusLg)}
		min={0}
		max={32}
		change={(from, value) => withShape(from, { radiusLg: rem(value) })}
	/>
	<Range
		label="Line width"
		value={pixels(scheme.shape.borderWidth)}
		min={1}
		max={3}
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
	{#each LOOKS as look (look.label)}<RecipeRow {look} />{/each}
</Section>

<Section title="Shadows, texture and motion">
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
			value={texture}
			options={textures}
			onchoose={(canvasTreatment) => draft.change(withShell(theme, { canvasTreatment }))}
		/>
	</Row>
</Section>
