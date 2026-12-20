import { expect, it } from 'vitest';
import { workspaceInitials } from './workspace-initials.ts';

it.each([
	['Northwind Editorial Studio Porto', 'NP'],
	['👩🏽‍💻_Design-Team', '👩🏽‍💻T'],
	['lisboa', 'L'],
	['  ', 'O']
])('uses the first and last workspace initials for %s', (name, expected) => {
	expect(workspaceInitials(name)).toBe(expected);
});
