import type { ThemeManifest } from '@openpost/ui/themes/index';
import type { ThemeReference } from './theme-library-model';

export interface ThemeLibraryItem {
	manifest: ThemeManifest;
	reference: ThemeReference;
	source: 'builtin' | 'organization';
	state?: 'draft' | 'published';
	hasDraftChanges?: boolean;
	assignedWorkspaces?: number;
}
