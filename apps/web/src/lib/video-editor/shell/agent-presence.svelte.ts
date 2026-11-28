/*
 * Truthful agent presence for the status chip. The relay reports `connected`
 * as soon as this browser registers, before any agent exists, so that state
 * shows nothing. An agent counts as attached once it sends an operation, and
 * stays attached for a short idle window after its last one.
 */
export type EditorRelayStatus = 'connected' | 'disconnected' | 'working';
export type EditorAgentPresenceState = 'none' | 'attached' | 'working';

/** How long an agent counts as attached after its last operation. */
export const AGENT_IDLE_MS = 120_000;

export class EditorAgentPresence {
	#relay = $state<EditorRelayStatus>('disconnected');
	#attached = $state(false);
	#timer: ReturnType<typeof setTimeout> | null = null;
	readonly #idleMs: number;

	constructor(idleMs = AGENT_IDLE_MS) {
		this.#idleMs = idleMs;
	}

	readonly state = $derived<EditorAgentPresenceState>(
		this.#relay === 'working'
			? 'working'
			: this.#relay === 'connected' && this.#attached
				? 'attached'
				: 'none'
	);

	/** The relay status, for diagnostics and the agent dot on the Assistant. */
	get relay(): EditorRelayStatus {
		return this.#relay;
	}

	onRelayStatus = (status: EditorRelayStatus): void => {
		this.#relay = status;
		if (status === 'working') {
			this.#attached = true;
			this.#clearTimer();
		} else if (status === 'connected' && this.#attached) {
			this.#clearTimer();
			this.#timer = setTimeout(() => {
				this.#attached = false;
				this.#timer = null;
			}, this.#idleMs);
		} else if (status === 'disconnected') {
			this.#attached = false;
			this.#clearTimer();
		}
	};

	#clearTimer(): void {
		if (this.#timer) clearTimeout(this.#timer);
		this.#timer = null;
	}

	dispose(): void {
		this.#clearTimer();
	}
}
