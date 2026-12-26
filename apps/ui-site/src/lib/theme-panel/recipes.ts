import type { ThemeComponentRecipe } from '@openpost/ui/themes/contracts';

export interface Look {
	label: string;
	/** Parts that share a look are changed together. */
	recipes: readonly ThemeComponentRecipe[];
	/** `also` lists older ids that are drawn the same. */
	options: readonly { id: string; name: string; also?: readonly string[] }[];
}

const FILL = [
	{ id: 'solid', name: 'Solid' },
	{ id: 'tonal', name: 'Tinted' },
	{ id: 'outlined', name: 'Outline' }
];

/** Only choices that can be seen. A theme file may still hold others. */
export const LOOKS: readonly Look[] = [
	{
		label: 'Buttons',
		recipes: ['button'],
		options: [
			{ id: 'dither', name: 'Dotted' },
			...FILL,
			{ id: 'pill', name: 'Pill' },
			{ id: 'precise', name: 'Sharp corners' }
		]
	},
	{
		label: 'Fields',
		recipes: ['input', 'select'],
		options: [
			{ id: 'outlined', name: 'Outline' },
			{ id: 'filled', name: 'Filled' },
			{ id: 'underlined', name: 'Underline' }
		]
	},
	{
		label: 'Checkboxes and switches',
		recipes: ['checkbox', 'radio', 'switch'],
		options: FILL
	},
	{
		label: 'Tabs',
		recipes: ['tabs'],
		options: [
			{ id: 'underline', name: 'Underline' },
			{ id: 'segmented', name: 'Track' },
			{ id: 'pill', name: 'Pill' }
		]
	},
	{
		label: 'Sidebar links',
		recipes: ['navigation'],
		options: [
			{ id: 'quiet', name: 'Soft' },
			{ id: 'tonal', name: 'Tinted' },
			{ id: 'outlined', name: 'Outline' }
		]
	},
	{
		label: 'Text links',
		recipes: ['link'],
		options: [
			{ id: 'plain', name: 'Plain' },
			{ id: 'subtle', name: 'Faint line' },
			{ id: 'underlined', name: 'Underline' }
		]
	},
	{
		label: 'Badges',
		recipes: ['badge'],
		options: [FILL[1], FILL[2], FILL[0]]
	},
	{
		label: 'Cards',
		recipes: ['card'],
		options: [
			{ id: 'outlined', name: 'Outline', also: ['paper'] },
			{ id: 'flat', name: 'Flat' },
			{ id: 'lifted', name: 'Shadow' },
			{ id: 'dither', name: 'Dotted' }
		]
	},
	{
		label: 'Lists',
		recipes: ['list'],
		options: [
			{ id: 'divided', name: 'Lines' },
			{ id: 'spaced', name: 'Boxes' },
			{ id: 'plain', name: 'Plain' }
		]
	},
	{
		label: 'Tables',
		recipes: ['table'],
		options: [
			{ id: 'ruled', name: 'Lines' },
			{ id: 'striped', name: 'Stripes' },
			{ id: 'plain', name: 'Plain' }
		]
	},
	{
		label: 'Page numbers',
		recipes: ['pagination'],
		options: [
			{ id: 'quiet', name: 'Soft' },
			{ id: 'outlined', name: 'Outline' },
			{ id: 'pill', name: 'Round' }
		]
	},
	{
		label: 'Dialogs',
		recipes: ['dialog'],
		options: [
			{ id: 'elevated', name: 'Shadow' },
			{ id: 'outlined', name: 'Outline' },
			{ id: 'flat', name: 'Flat' }
		]
	},
	{
		label: 'Menus and messages',
		recipes: ['popover', 'toast'],
		options: [
			{ id: 'elevated', name: 'Shadow' },
			{ id: 'outlined', name: 'Outline', also: ['flat'] }
		]
	},
	{
		label: 'Charts and pictures',
		recipes: ['decoration'],
		options: [
			{ id: 'dither', name: 'Dotted' },
			{
				id: 'none',
				name: 'Smooth',
				also: ['editorial', 'playful', 'botanical', 'study', 'tactile', 'precision']
			}
		]
	}
];
