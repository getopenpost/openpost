import type { ImageGradeBackend } from '#lib/editor-color-grade/image-grade.ts';
import type { ImageEditorImageGeometry } from './image-geometry';

export type FabricModule = typeof import('fabric');
export type FabricCanvas = InstanceType<FabricModule['Canvas']>;
export type FabricStaticCanvas = InstanceType<FabricModule['StaticCanvas']>;

export type FabricObject = InstanceType<FabricModule['FabricObject']> & {
	__imageEditorLayerID?: string;
	__imageEditorDecorationKind?: 'stroke' | 'inner_shadow';
	__imageEditorObjectURL?: string;
	__imageEditorSourceWidth?: number;
	__imageEditorSourceHeight?: number;
	__imageEditorGradeApplied?: boolean;
	__imageEditorAnimationSourceIndex?: number;
	snapAngle?: number;
	snapThreshold?: number;
	__corner?: string;
};
export type FabricImageObject = InstanceType<FabricModule['FabricImage']> &
	FabricObject & {
		__imageEditorGradeApplied?: boolean;
		__imageEditorGradeSource?: ReturnType<FabricImageObject['getElement']>;
		__imageEditorGradeKey?: string;
		__imageEditorFilterKey?: string;
		__imageEditorGradeGeometry?: ImageEditorImageGeometry;
		__imageEditorGradeCanvas?: HTMLCanvasElement;
		__imageEditorGradeBackend?: ImageGradeBackend;
		__imageEditorRenderWidth?: number;
		__imageEditorRenderHeight?: number;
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
