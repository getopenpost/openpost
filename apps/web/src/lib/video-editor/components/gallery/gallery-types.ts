import type { LibraryRecipe } from '../../library/types';
import type { GalleryLayoutItem, GalleryLayoutSection } from './gallery-layout';

export interface GalleryItem extends GalleryLayoutItem {
	/** Catalogue id and recipe that the favourite star saves to the library. */
	favorite?: { catalogId: string; recipe: LibraryRecipe };
	/** Present when the item cannot be used now; shown instead of the action hint. */
	disabledReason?: string;
	/** Shows a spinner over the card while its action runs. */
	busy?: boolean;
	/** Inline failure for this card, such as a download that did not finish. */
	failure?: string;
}

export type GallerySection<T extends GalleryItem> = GalleryLayoutSection<T>;

export interface GalleryEmpty {
	title: string;
	description?: string;
	actionLabel?: string;
	onAction?: () => void;
}
