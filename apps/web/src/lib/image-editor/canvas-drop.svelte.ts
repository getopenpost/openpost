import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent
} from '#lib/query/authorization-boundary.ts';
import type { ImageEditorController } from './editor.svelte';
import {
	containsExternalImageDrag,
	containsImageEditorMediaDrag,
	externalFiles,
	readImageEditorMediaDrag,
	type ImageEditorMediaDragPayload
} from './media-drag';
import { inspectImageEditorMediaAnimation } from './media-ingestion';
import type { SelectionPoint } from './selection';

interface CanvasDropEnvironment {
	editor: ImageEditorController;
	documentPoint(event: DragEvent): SelectionPoint | null;
	/** The picture a drop at this point would take the place of. */
	swapTarget(point: SelectionPoint): string | undefined;
	onFiles(files: File[], point: SelectionPoint, pageID: string, replace?: string): void;
	onError(cause: unknown): void;
}

function carriesImage({ dataTransfer }: DragEvent): boolean {
	return containsImageEditorMediaDrag(dataTransfer) || containsExternalImageDrag(dataTransfer);
}

/** Pictures dragged onto the canvas from the Add panel or from the computer. */
export class ImageEditorCanvasDrop {
	active = $state(false);
	replacing = $state<string>();
	/** Every child the pointer crosses sends an enter and a leave. */
	private depth = 0;
	private readonly abort = new AbortController();

	constructor(private readonly environment: CanvasDropEnvironment) {}

	dispose(): void {
		this.abort.abort();
	}

	readonly enter = (event: DragEvent): void => {
		if (!carriesImage(event)) return;
		event.preventDefault();
		this.depth += 1;
		this.active = true;
	};

	readonly over = (event: DragEvent): void => {
		if (!carriesImage(event)) return;
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
		const point = this.environment.documentPoint(event);
		this.replacing = point ? this.environment.swapTarget(point) : undefined;
		this.active = true;
	};

	readonly leave = (event: DragEvent): void => {
		if (!carriesImage(event)) return;
		this.depth = Math.max(0, this.depth - 1);
		if (this.depth === 0) this.end();
	};

	readonly drop = (event: DragEvent): void => {
		const { editor, documentPoint, onFiles } = this.environment;
		const media = readImageEditorMediaDrag(event.dataTransfer);
		const files = media ? [] : externalFiles(event.dataTransfer);
		this.end();
		if (!media && files.length === 0) return;
		event.preventDefault();
		if (!editor.canEdit) return;
		const point = documentPoint(event);
		if (!point) return;
		// Several files are new pictures; one file over a picture is a better version of it.
		const swap = files.length > 1 ? undefined : this.environment.swapTarget(point);
		if (media) void this.place(media, point, swap);
		else onFiles(files, point, editor.activePageID, swap);
	};

	private end(): void {
		this.depth = 0;
		this.active = false;
		this.replacing = undefined;
	}

	private async place(
		media: ImageEditorMediaDragPayload,
		point: SelectionPoint,
		swap?: string
	): Promise<void> {
		const { editor, onError } = this.environment;
		const { signal } = this.abort;
		const { id, activePageID, workspaceID } = editor;
		const session = captureQueryMutationSession();
		const samePage = () =>
			!signal.aborted && editor.id === id && editor.activePageID === activePageID;
		try {
			const animation = await inspectImageEditorMediaAnimation(media, signal);
			if (
				samePage() &&
				editor.workspaceID === workspaceID &&
				queryMutationSessionIsCurrent(session)
			) {
				if (swap)
					editor.replaceImage(swap, {
						...media,
						width: media.width ?? 0,
						height: media.height ?? 0,
						animation
					});
				else editor.addImage({ ...media, animation }, point, activePageID);
			}
		} catch (cause) {
			if (samePage()) onError(cause);
		}
	}
}
