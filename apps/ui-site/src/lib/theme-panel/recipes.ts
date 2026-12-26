import {
	THEME_COMPONENT_RECIPE_OPTIONS,
	type ThemeComponentRecipe
} from '@openpost/ui/themes/contracts';

const NAMES: Record<string, string> = {
	tonal: 'Tinted',
	outlined: 'Outline',
	underlined: 'Underlined',
	precise: 'Small corners',
	dither: 'Dotted',
	subtle: 'Faint line',
	plain: 'Plain',
	segmented: 'Track',
	ruled: 'Lines',
	divided: 'Lines',
	spaced: 'Gaps',
	illustrated: 'With drawing',
	framed: 'In a frame',
	none: 'None',
	playful: 'Bubbles',
	botanical: 'Soft glow',
	editorial: 'Underline',
	study: 'Ruled paper',
	tactile: 'Pinned note',
	precision: 'Grid'
};

function named(option: string): string {
	return NAMES[option] ?? `${option.charAt(0).toUpperCase()}${option.slice(1)}`;
}

export interface Recipe {
	recipe: ThemeComponentRecipe;
	label: string;
	options: { id: string; name: string }[];
}

const LABELS: [ThemeComponentRecipe, string][] = [
	['button', 'Buttons'],
	['input', 'Text fields'],
	['select', 'Selects'],
	['card', 'Cards'],
	['container', 'Sections'],
	['tabs', 'Tabs'],
	['navigation', 'Sidebar links'],
	['link', 'Links in text'],
	['table', 'Tables'],
	['list', 'Lists'],
	['badge', 'Badges'],
	['chip', 'Filters'],
	['switch', 'Switches'],
	['checkbox', 'Checkboxes'],
	['radio', 'Radio buttons'],
	['dialog', 'Dialogs'],
	['popover', 'Menus'],
	['toast', 'Messages'],
	['toolbar', 'Toolbars'],
	['pagination', 'Page numbers'],
	['emptyState', 'Empty pages'],
	['loadingState', 'Loading'],
	['editorChrome', 'Editor panels'],
	['decoration', 'Pattern']
];

export const RECIPES: Recipe[] = LABELS.map(([recipe, label]) => ({
	recipe,
	label,
	options: THEME_COMPONENT_RECIPE_OPTIONS[recipe].map((id) => ({ id, name: named(id) }))
}));
