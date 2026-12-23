import type { ThemeManifest } from '@openpost/ui/themes/contracts';

export interface TriedTheme {
	workspaceID: string;
	manifest: ThemeManifest;
	/** Chosen for good. The page keeps wearing it until the saved theme has been read back. */
	kept?: boolean;
}

/**
 * The theme the page wears while someone browses themes. It is never saved and never
 * remembered as the start theme; clearing it puts the workspace's own theme back.
 */
class ThemeTryOn {
	current = $state.raw<TriedTheme | null>(null);

	show(workspaceID: string, manifest: ThemeManifest) {
		this.current = { workspaceID, manifest };
	}

	/** Holds a chosen theme on the page while its save and the read after it are on their way. */
	keep(workspaceID: string, manifest: ThemeManifest) {
		this.current = { workspaceID, manifest, kept: true };
	}

	clear() {
		this.current = null;
	}
}

export const themeTryOn = new ThemeTryOn();
