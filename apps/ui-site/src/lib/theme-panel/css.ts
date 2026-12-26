import { themeSchemeToCssVariables } from '@openpost/ui/themes/runtime';
import type { ThemeScheme } from '@openpost/ui/themes/contracts';
import { worn } from '#lib/theme/worn.svelte.ts';

/** The theme as the CSS variables every component reads. */
export function themeCss(): string {
	const block = (selector: string, scheme: ThemeScheme) => {
		const variables = Object.entries(themeSchemeToCssVariables(worn.resolved(scheme)));
		return `${selector} {\n${variables.map(([name, value]) => `  ${name}: ${value};`).join('\n')}\n}\n`;
	};
	const [first, second] = worn.theme.supportedSchemes;
	return [first && block(':root', first), second && block(`.${second}`, second)]
		.filter(Boolean)
		.join('\n');
}
