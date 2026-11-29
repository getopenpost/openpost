import { getContext, setContext } from 'svelte';
import type { ImageEditorCommandID } from './commands';

/** The shell's command runner, shared with the canvas and Layers context menus. */
export interface ImageEditorCommandRunner {
	execute(id: ImageEditorCommandID): void;
	enabled(id: ImageEditorCommandID): boolean;
	label(id: ImageEditorCommandID): string;
	shortcut(id: ImageEditorCommandID): string;
	disabledReason(id: ImageEditorCommandID): string;
}

const IMAGE_EDITOR_COMMAND_RUNNER = Symbol('image-editor-command-runner');

export function provideImageEditorCommands(runner: ImageEditorCommandRunner): void {
	setContext(IMAGE_EDITOR_COMMAND_RUNNER, runner);
}

export function useImageEditorCommands(): ImageEditorCommandRunner | undefined {
	return getContext<ImageEditorCommandRunner | undefined>(IMAGE_EDITOR_COMMAND_RUNNER);
}
