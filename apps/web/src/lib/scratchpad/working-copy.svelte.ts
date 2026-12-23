import type { ScratchpadItem } from '@openpost/query-catalog';
import { untrack } from 'svelte';
import { m } from '#lib/paraglide/messages.js';
import { ApiProblem, toUserMessage } from '#lib/errors.ts';
import { editInput, removeNote, saveNote, savedNote, type Input } from './client.ts';

// Persist only the author’s work in this tab. The saved revision travels
// with it. A remote edit can never silently inherit an older tab's copy.
export function workingCopy(initial: ScratchpadItem, owner: string) {
	const key = 'openpost:working:' + owner + ':' + initial.id;
	let base = $state.raw(initial);
	let form = $state<Input>(editInput(initial));
	let dirty = $state(false);
	let saving = $state(false);
	let error = $state('');
	// The saved note moved on without these edits. Only the author picks which stays.
	let conflicted = $state(false);
	let protectedLocally = $state(false);
	let timer: ReturnType<typeof setTimeout> | undefined;
	let deleting = false;
	let active: Promise<void> | undefined;
	let sequence = 0;
	let closed = false;

	function protect() {
		try {
			sessionStorage.setItem(key, JSON.stringify(form));
			protectedLocally = true;
		} catch {
			protectedLocally = false;
		}
	}
	function clear() {
		try {
			sessionStorage.removeItem(key);
		} catch {
			/* Optional local recovery. */
		}
		protectedLocally = false;
	}
	function scheduleSave() {
		clearTimeout(timer);
		if (!closed && !deleting) timer = setTimeout(() => void flush(), 700);
	}
	function changed() {
		dirty = true;
		sequence++;
		protect();
		scheduleSave();
	}
	function restore() {
		try {
			const raw = sessionStorage.getItem(key);
			if (!raw) return;
			const saved: Input = JSON.parse(raw);
			saved.source_url = saved.source_url?.trim() ?? '';
			if (saved.workspace_id !== initial.workspace_id || !saved.expected_revision) return;
			form = saved;
			if (saved.expected_revision !== initial.revision) {
				const current = editInput(initial);
				if (
					JSON.stringify({ ...saved, expected_revision: initial.revision }) ===
					JSON.stringify(current)
				) {
					clear();
					form = current;
					return;
				}
				dirty = true;
				protectedLocally = true;
				conflicted = true;
				error = m.create_work_conflict();
			} else changed();
		} catch {
			/* Start from the server when local storage is unavailable. */
		}
	}
	untrack(restore);

	async function drain() {
		saving = true;
		error = '';
		conflicted = false;
		try {
			while (dirty && !closed && !deleting) {
				const version = sequence;
				const request = $state.snapshot(form);
				base = await saveNote(request, initial.id);
				form.expected_revision = base.revision;
				dirty = sequence !== version;
				if (!dirty) clear();
				else protect();
			}
		} catch (cause) {
			conflicted = cause instanceof ApiProblem && cause.status === 409;
			error = conflicted ? m.create_work_conflict() : toUserMessage(cause, m.scratchpad_failed());
		} finally {
			saving = false;
		}
	}
	async function flush() {
		if (deleting || closed) return;
		clearTimeout(timer);
		timer = undefined;
		if (!active && dirty)
			active = drain().finally(() => {
				active = undefined;
			});
		await active;
		return dirty ? undefined : base;
	}
	return {
		get form() {
			return form;
		},
		get dirty() {
			return dirty;
		},
		get error() {
			return error;
		},
		get conflicted() {
			return conflicted;
		},
		get saving() {
			return saving;
		},
		get local() {
			return protectedLocally;
		},
		changed,
		flush,
		/** Saves these edits over the version that got there first. */
		async keep() {
			saving = true;
			try {
				const latest = await savedNote(initial.workspace_id, initial.id);
				form.expected_revision = latest.revision;
				dirty = true;
				protect();
			} catch (cause) {
				error = toUserMessage(cause, m.scratchpad_failed());
				return;
			} finally {
				saving = false;
			}
			await flush();
		},
		async remove() {
			const pending = timer !== undefined;
			deleting = true;
			clearTimeout(timer);
			timer = undefined;
			try {
				await active;
				await removeNote(base);
			} catch (cause) {
				deleting = false;
				if (pending && dirty) scheduleSave();
				throw cause;
			}
		},
		dispose() {
			closed = true;
			clearTimeout(timer);
		},
		discard() {
			clearTimeout(timer);
			clear();
			dirty = false;
			conflicted = false;
			error = '';
		}
	};
}
