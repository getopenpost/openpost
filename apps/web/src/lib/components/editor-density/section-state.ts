/**
 * Device-local open state of editor panel sections, keyed by section id (not
 * by item), so a section stays open or closed as the selection changes.
 */
import { z } from 'zod';

const STORAGE_KEY = 'openpost.editor-sections.v1';
const storedSections = z.record(z.string(), z.boolean());

let cache: Record<string, boolean> | null = null;

function load(): Record<string, boolean> {
	if (cache) return cache;
	cache = {};
	try {
		const parsed = storedSections.safeParse(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'));
		if (parsed.success) cache = parsed.data;
	} catch {
		// Storage can be unavailable (private mode, blocked site data): use defaults.
	}
	return cache;
}

export function sectionOpen(id: string, fallback: boolean): boolean {
	return load()[id] ?? fallback;
}

export function rememberSectionOpen(id: string, open: boolean): void {
	const state = load();
	state[id] = open;
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
	} catch {
		// Remembering is a convenience; the section still toggles.
	}
}
