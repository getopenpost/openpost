/**
 * Whether this is our Hosted service. Only the Hosted server puts the edition
 * tag in the page, so a page without it is self-hosted.
 */
export function isHostedEdition(): boolean {
	return (
		typeof document !== 'undefined' &&
		document.querySelector<HTMLMetaElement>('meta[name="openpost-edition"]')?.content === 'cloud'
	);
}
