import type { ThemeScheme } from '@openpost/ui/themes/contracts';

/** Read by the script in app.html, which dresses the first frame before any module runs. */
const KEY = 'openpost-ui-start';

/** Keeps what the page wears, so the next visit opens in it. */
export function rememberStart(root: HTMLElement, scheme: ThemeScheme): void {
	const attributes: Record<string, string> = {};
	for (const { name, value } of root.attributes)
		if (name.startsWith('data-theme-')) attributes[name] = value;
	const variables: Record<string, string> = {};
	for (const name of root.style)
		if (name.startsWith('--')) variables[name] = root.style.getPropertyValue(name);
	try {
		const kept = JSON.parse(localStorage.getItem(KEY) ?? '{}');
		localStorage.setItem(KEY, JSON.stringify({ ...kept, [scheme]: { attributes, variables } }));
	} catch {
		// Without storage the next visit starts in the default theme.
	}
}
