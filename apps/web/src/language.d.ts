/** lib/build/own-language.ts puts every language but English in a file of its own. */
declare module 'virtual:openpost-language' {
	export function loadLanguage(locale: string): Promise<void>;
}
