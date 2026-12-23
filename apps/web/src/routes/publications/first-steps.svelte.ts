import { readLocalStorage, writeLocalStorage } from '#lib/safe-storage.ts';

const keyFor = (workspaceId: string) => `openpost-first-steps-hidden:${workspaceId}`;

/** Remembers, per workspace on this device, that the first steps are over for good. */
export class FirstStepsMemory {
	#hidden = $state<Record<string, boolean>>({});

	hidden(workspaceId: string): boolean {
		return this.#hidden[workspaceId] ?? readLocalStorage(keyFor(workspaceId)) === 'true';
	}

	hide(workspaceId: string) {
		this.#hidden[workspaceId] = true;
		writeLocalStorage(keyFor(workspaceId), 'true');
	}
}
