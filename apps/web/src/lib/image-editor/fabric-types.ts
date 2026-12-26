import type { LayerPhoto } from './layer-photo';

export type FabricModule = typeof import('fabric');
export type FabricCanvas = InstanceType<FabricModule['Canvas']>;
export type FabricStaticCanvas = InstanceType<FabricModule['StaticCanvas']>;

export type FabricObject = InstanceType<FabricModule['FabricObject']> & {
	__imageEditorLayerID?: string;
	__imageEditorDecorationKind?: 'stroke' | 'inner_shadow';
	__imageEditorPhoto?: LayerPhoto;
	/** How far this object draws outside its own box, in its own units. */
	__imageEditorOverhang?: () => number;
	/** Set when the object's renderer replaces the opacity Fabric gives it. */
	__imageEditorOwnOpacity?: boolean;
	snapAngle?: number;
	snapThreshold?: number;
	__corner?: string;
};

interface FabricObjectCollection extends FabricObject {
	getObjects(): InstanceType<FabricModule['FabricObject']>[];
}

export interface EditableFabricText extends FabricObject {
	text: string;
	hiddenTextarea?: HTMLTextAreaElement | null;
	selectionStart: number;
	selectionEnd: number;
	styles: Record<number, Record<number, Record<string, string | number | boolean>>>;
	get2DCursorLocation(
		index: number,
		skipWrapping?: boolean
	): { lineIndex: number; charIndex: number };
	initDimensions(): void;
	enterEditing(): void;
	setSelectionStart(index: number): void;
	setSelectionEnd(index: number): void;
	getSelectionStartFromPointer(event: Event): number;
	selectAll?(): void;
	isEditing?: boolean;
	ctrlKeysMapUp: InstanceType<FabricModule['IText']>['ctrlKeysMapUp'];
}

export function isFabricObjectCollection(object: FabricObject): object is FabricObjectCollection {
	return 'getObjects' in object;
}

export function isEditableFabricText(object: FabricObject): object is EditableFabricText {
	return 'enterEditing' in object && 'initDimensions' in object && 'text' in object;
}

export function imageEditorFabricObjects(
	objects: InstanceType<FabricModule['FabricObject']>[]
): FabricObject[] {
	// SAFETY: ImageEditor metadata is optional and is attached only to objects owned by this adapter.
	return objects as FabricObject[];
}

export function setFabricRenderer(
	object: FabricObject,
	render: (context: CanvasRenderingContext2D) => void
): void {
	Object.assign(object, { _render: render });
}
