import { expect, it } from 'vitest';
import { personInitials, workspaceInitials } from './workspace-initials.ts';

it.each([
	['Northwind Editorial Studio Porto', 'NP'],
	['👩🏽‍💻_Design-Team', '👩🏽‍💻T'],
	['lisboa', 'L'],
	['  ', 'O']
])('uses the first and last workspace initials for %s', (name, expected) => {
	expect(workspaceInitials(name)).toBe(expected);
});

it.each([
	['Ana Maria Silva', 'AS'],
	['lisboa', 'LI'],
	['👩🏽‍💻 Ana 🇵🇹', '👩🏽‍💻🇵🇹'],
	['e\u0301lodie', 'E\u0301L'],
	['jane.doe@example.com', 'JD'],
	['@rodrigo@mastodon.social', 'RO'],
	['  ', '?']
])('uses whole letters for the initials of %s', (name, expected) => {
	expect(personInitials(name)).toBe(expected);
});

it('fits a single whole letter in a small avatar', () => {
	expect(personInitials('👩🏽‍💻 Ana', 1)).toBe('👩🏽‍💻');
});
