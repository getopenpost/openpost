import { goto } from '$app/navigation';
import { publicationDetailQueryOptions } from '@openpost/query-catalog';
import { resolveAppPath } from '#lib/app-path.ts';
import { toUserMessage } from '#lib/errors.ts';
import { ownPath } from '#lib/leave-app.ts';
import { m } from '#lib/paraglide/messages.js';
import { ideate } from '#lib/post-builder/ideate.svelte.ts';
import { publicationPreviewText } from '#lib/publication-preview.ts';
import {
	duplicatePublicationAsDraft,
	type DuplicateOutcome
} from '#lib/publications/post-actions.ts';
import { queryAPI } from '#lib/query/api.ts';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent
} from '#lib/query/authorization-boundary.ts';
import { queryClient } from '#lib/query/client.ts';
import { showToast } from '#lib/toast.ts';

const readPost = (workspaceId: string, id: string) =>
	queryClient.fetchQuery(publicationDetailQueryOptions(queryAPI, workspaceId, id));

type ReusablePublication = Awaited<ReturnType<typeof readPost>>;

export interface PostAgainDependencies {
	readPost: (workspaceId: string, id: string) => Promise<ReusablePublication>;
	duplicatePublicationAsDraft: (
		publication: ReusablePublication,
		options: { idempotencyKey: string; isCurrent: () => boolean }
	) => Promise<DuplicateOutcome>;
	goto: (url: string) => Promise<void>;
	showToast: (message: string, type: 'error') => void;
	captureSession: () => () => boolean;
}

const defaultPostAgainDeps: PostAgainDependencies = {
	readPost,
	duplicatePublicationAsDraft,
	goto: (url) => goto(ownPath(url)),
	showToast: (message, type) => showToast(message, type),
	captureSession: () => {
		const session = captureQueryMutationSession();
		return () => queryMutationSessionIsCurrent(session);
	}
};

const MAX_COPIES = 100;

/** One key per post, so a second press opens the same copy. */
const copies = new Map<string, string>();

function copyKeyFor(id: string): string {
	const existing = copies.get(id);
	if (existing !== undefined) {
		copies.delete(id);
		copies.set(id, existing);
		return existing;
	}
	const created = crypto.randomUUID();
	copies.set(id, created);
	if (copies.size > MAX_COPIES) {
		const oldest = copies.keys().next().value;
		if (oldest !== undefined) copies.delete(oldest);
	}
	return created;
}

/** Opens a draft with the post's words, pictures and accounts, ready for a new time. */
export async function postAgain(
	workspaceId: string,
	id: string,
	overrides?: Partial<PostAgainDependencies>
) {
	const deps: PostAgainDependencies = { ...defaultPostAgainDeps, ...overrides };
	const isCurrent = deps.captureSession();
	const idempotencyKey = copyKeyFor(id);
	try {
		const outcome = await deps.duplicatePublicationAsDraft(await deps.readPost(workspaceId, id), {
			idempotencyKey,
			isCurrent
		});
		if (outcome.status === 'failed') deps.showToast(outcome.message, 'error');
		if (outcome.status === 'created')
			await deps.goto(resolveAppPath(`/publications/${encodeURIComponent(outcome.draft.id)}`));
	} catch (cause) {
		if (isCurrent()) deps.showToast(toUserMessage(cause, m.publication_copy_failed()), 'error');
	}
}

/** Opens the post builder with the old post as its starting point, for the same accounts. */
export async function writeFollowUp(workspaceId: string, id: string) {
	const session = captureQueryMutationSession();
	try {
		const post = await readPost(workspaceId, id);
		if (!queryMutationSessionIsCurrent(session)) return;
		const words = publicationPreviewText(post);
		const [opening = ''] = words.split('\n');
		ideate.show({
			workspaceId,
			contextKey: `follow-up:${id}`,
			input: {
				workspace_id: workspaceId,
				idea: m.search_follow_up_idea({
					post: opening.length > 120 ? `${opening.slice(0, 120).trimEnd()}…` : opening
				}),
				account_ids: [
					...new Set((post.renditions ?? []).map(({ social_account_id }) => social_account_id))
				],
				context_notes: words
			}
		});
	} catch (cause) {
		if (queryMutationSessionIsCurrent(session))
			showToast(toUserMessage(cause, m.search_follow_up_failed()), 'error');
	}
}
