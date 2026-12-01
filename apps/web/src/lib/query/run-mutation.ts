import { createOpenPostQueryError } from '@openpost/query-catalog';
import { isAbortError, toUserMessage } from '#lib/errors.ts';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent,
	type QueryMutationSession
} from './authorization-boundary';

/**
 * One settings-style mutation: busy flag, error message and the guard that
 * keeps a late result from landing on another actor, workspace or form.
 */
export interface ScopedMutation<T> {
	/** The translated sentence for what failed, for `toUserMessage`. */
	context: string;
	/** The work. Throw on failure; `throwIfProblem` turns API problems into errors. */
	run: (scope: ScopedMutationScope) => Promise<T>;
	/** A scope check beyond the signed-in actor, such as the open workspace or a request sequence. */
	isCurrent?: () => boolean;
	setBusy?: (busy: boolean) => void;
	/** Receives '' when the mutation starts and the user-facing message when it fails. */
	setError?: (message: string) => void;
	onSuccess?: (value: T, scope: ScopedMutationScope) => void | Promise<void>;
}

export interface ScopedMutationScope {
	readonly session: QueryMutationSession;
	/** False once the actor, session or caller scope moved on; skip projecting results then. */
	current(): boolean;
}

export type ScopedMutationResult<T> =
	| { ok: true; value: T }
	| { ok: false; message: string; current: boolean };

export async function runScopedMutation<T>(
	mutation: ScopedMutation<T>
): Promise<ScopedMutationResult<T>> {
	const session = captureQueryMutationSession();
	const scope: ScopedMutationScope = {
		session,
		current: () => queryMutationSessionIsCurrent(session) && (mutation.isCurrent?.() ?? true)
	};
	mutation.setBusy?.(true);
	mutation.setError?.('');
	try {
		const value = await mutation.run(scope);
		if (!scope.current()) return { ok: false, message: '', current: false };
		await mutation.onSuccess?.(value, scope);
		return { ok: true, value };
	} catch (error) {
		const current = scope.current();
		if (isAbortError(error)) return { ok: false, message: '', current };
		const message = toUserMessage(error, mutation.context);
		if (current) mutation.setError?.(message);
		return { ok: false, message, current };
	} finally {
		if (scope.current()) mutation.setBusy?.(false);
	}
}

/** Throws the API problem as an error `toUserMessage` can explain. */
export function throwIfProblem(
	result: { error?: unknown; response: Pick<Response, 'status'> },
	fallback: string
): void {
	if (result.error === undefined || result.error === null) return;
	throw createOpenPostQueryError(result.response.status, result.error, fallback);
}
