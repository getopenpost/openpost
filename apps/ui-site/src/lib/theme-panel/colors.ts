import type { ThemeColorToken } from '@openpost/ui/themes/contracts';

export interface ColorPart {
	name: string;
	token: ThemeColorToken;
	/** The fill behind a text or a border, so its swatch looks like what it colors. */
	on?: ThemeColorToken;
	border?: boolean;
}

/** A line of the color list: what it colors, and the colors it is made of. */
export interface ColorRow {
	label: string;
	parts: ColorPart[];
}

const fill = (token: ThemeColorToken): ColorPart => ({ name: 'Fill', token });
const text = (token: ThemeColorToken, on: ThemeColorToken): ColorPart => ({
	name: 'Text',
	token,
	on
});
const border = (token: ThemeColorToken, on: ThemeColorToken): ColorPart => ({
	name: 'Border',
	token,
	on,
	border: true
});
const pair = (label: string, token: ThemeColorToken, ink: ThemeColorToken): ColorRow => ({
	label,
	parts: [fill(token), text(ink, token)]
});
const one = (label: string, token: ThemeColorToken): ColorRow => ({
	label,
	parts: [{ name: '', token }]
});

/** Every color people see. The rest of a theme's colors follow these. */
export const COLOR_GROUPS: { title: string; rows: ColorRow[] }[] = [
	{
		title: 'Page',
		rows: [
			one('Background', 'canvas'),
			one('Text', 'ink'),
			one('Quiet text', 'mutedInk'),
			one('Cards', 'surface'),
			one('Menus and dialogs', 'surfaceRaised'),
			one('Quiet areas', 'surfaceSunken'),
			one('Lines', 'border'),
			one('Links', 'actionLink'),
			pair('Selected', 'selection', 'selectionInk'),
			one('Focus ring', 'focus')
		]
	},
	{
		title: 'Buttons',
		rows: [
			pair('Brand', 'actionFocal', 'actionFocalInk'),
			pair('Main', 'actionPrimary', 'actionPrimaryInk'),
			{
				label: 'Regular',
				parts: [
					fill('actionOrdinary'),
					text('actionOrdinaryInk', 'actionOrdinary'),
					border('actionOrdinaryBorder', 'actionOrdinary')
				]
			},
			pair('Quiet', 'actionQuiet', 'actionQuietInk'),
			pair('Delete', 'actionDestructive', 'actionDestructiveInk')
		]
	},
	{
		title: 'Fields',
		rows: [
			{
				label: 'Text fields',
				parts: [fill('field'), text('fieldInk', 'field'), border('fieldBorder', 'field')]
			}
		]
	},
	{
		title: 'Sidebar',
		rows: [
			{
				label: 'Sidebar',
				parts: [fill('sidebar'), text('sidebarInk', 'sidebar'), border('sidebarBorder', 'sidebar')]
			},
			pair('Current page', 'sidebarActive', 'sidebarActiveInk')
		]
	},
	{
		title: 'Messages',
		rows: [
			pair('Success', 'success', 'successInk'),
			pair('Warning', 'warning', 'warningInk'),
			pair('Error', 'danger', 'dangerInk'),
			pair('Information', 'info', 'infoInk')
		]
	},
	{
		title: 'Charts',
		rows: [
			{
				label: 'Series',
				parts: (['chart1', 'chart2', 'chart3', 'chart4', 'chart5'] as const).map(
					(token, index) => ({ name: `${index + 1}`, token })
				)
			}
		]
	}
];

export function rowsWith(tokens: readonly ThemeColorToken[]): ColorRow[] {
	return COLOR_GROUPS.flatMap(({ rows }) => rows).filter(({ parts }) =>
		parts.some(({ token }) => tokens.includes(token))
	);
}
