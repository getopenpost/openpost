import { createContext, tick, untrack } from 'svelte';

export const REFERENCE_TYPE = 'application/openpost-workflow-reference';

type VariableField = {
	id: string;
	label: string;
	/** Adds the variable at the caret. */
	insert: (reference: string) => void;
};

/** Connects the values a step can use with the settings that take them. */
export class VariableFields {
	/** The variable being dragged, so the fields that take it can show it. */
	dragging = $state('');
	#fields = $state.raw<VariableField[]>([]);
	#last = $state('');
	/** Where a pressed value goes: the field used last, or else the first one. */
	readonly current = $derived(
		this.#fields.find((field) => field.id === this.#last) ?? this.#fields[0]
	);

	add(field: VariableField): () => void {
		untrack(() => (this.#fields = [...this.#fields, field]));
		return () => {
			this.#fields = this.#fields.filter((item) => item !== field);
		};
	}

	use(id: string) {
		this.#last = id;
	}

	/** Shows the settings when a narrow window hides them behind the values. */
	reveal?: () => void;

	async press(reference: string) {
		const field = this.current;
		if (!field) return;
		this.reveal?.();
		await tick();
		field.insert(reference);
	}
}

const [getContext, setContext] = createContext<VariableFields>();
export const provideVariableFields = setContext;

/** Run history and other read-only views show the same values with no fields to fill. */
export function variableFields(): VariableFields | undefined {
	try {
		return getContext();
	} catch {
		return undefined;
	}
}
