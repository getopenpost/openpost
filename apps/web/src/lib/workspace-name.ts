import { m } from '#lib/paraglide/messages.js';

const nameLimit = 100;

export function validateWorkspaceName(value: string) {
	// Go trims the Unicode next-line character too. Submit exactly what we count.
	const name = value.replaceAll('\u0085', ' ').trim();
	if (!name) return { name, error: m.settings_workspace_name_required() };
	const count = Array.from(name).length;
	const error = count > nameLimit ? `${m.compose_character_limits()}: ${count}/${nameLimit}` : '';
	return { name, error };
}
