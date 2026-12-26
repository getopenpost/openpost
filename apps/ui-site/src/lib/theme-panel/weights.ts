const NAMES = new Map([
	[100, 'Thin'],
	[200, 'Extra light'],
	[300, 'Light'],
	[400, 'Regular'],
	[500, 'Medium'],
	[600, 'Semibold'],
	[700, 'Bold'],
	[800, 'Extra bold'],
	[900, 'Black']
]);

export const weightName = (weight: number): string => NAMES.get(weight) ?? `${weight}`;
