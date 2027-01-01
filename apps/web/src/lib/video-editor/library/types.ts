import type { CustomDefinition } from '../definitions/types';
import type { TransitionDirection, Project } from '../project/types';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimerSettings } from '../timers/timer';
import type { TextStylePresetId, AnimationPreset } from '../project/types';
import type { EffectTemplate } from '../timeline/effect-drop';

export type LibraryRecipe =
	| {
			kind: 'selection';
			project: Project;
			media: Array<{ metadata: MediaMetadata; blob: Blob }>;
	  }
	| {
			kind: 'transition';
			presentation: string;
			direction?: TransitionDirection;
			/** What a transition made by hand needs in another project. */
			definitions?: CustomDefinition[];
	  }
	| {
			kind: 'text-style';
			selection: Extract<LibraryRecipe, { kind: 'selection' }>;
	  }
	| { kind: 'timer'; timer: TimerSettings }
	| { kind: 'text'; presetId: TextStylePresetId }
	| {
			kind: 'effects';
			effects: EffectTemplate[];
			definitions?: CustomDefinition[];
	  }
	| { kind: 'animation'; preset: AnimationPreset };

export interface LibraryTextSlot {
	name: string;
	target_id: string;
	max_characters: number;
}

export interface LibraryEntry {
	owner?: string;
	slots?: LibraryTextSlot[];
	id: string;
	scope: string;
	name: string;
	collection: string;
	favorite: boolean;
	favoriteOwnerID?: string;
	position: number;
	lastUsed?: number;
	recipe: LibraryRecipe;
}
