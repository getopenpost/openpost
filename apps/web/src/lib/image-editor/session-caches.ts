const sessionClearCallbacks = new Set<() => void>();

/**
 * Register a cache-clearing hook invoked when the authenticated user or active
 * Workspace changes. Kept dependency-free so core auth/workspace stores never
 * pull Image Editor runtime modules into the initial app bundle.
 */
export function onImageEditorSessionChange(clear: () => void): () => void {
	sessionClearCallbacks.add(clear);
	return () => {
		sessionClearCallbacks.delete(clear);
	};
}

export function clearImageEditorSessionCaches(): void {
	for (const clear of sessionClearCallbacks) {
		clear();
	}
}
