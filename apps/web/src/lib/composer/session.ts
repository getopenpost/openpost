import type { components } from '#lib/api/types.js';

type CreatePublication = components['schemas']['CreatePublicationBody'];
type ValidationIssue = components['schemas']['ValidationIssue'];
type PublicationAction = components['schemas']['ActionOutputBody'];
type DeliveryOutcome = components['schemas']['RenditionActionOutcome'];

export type PublicationDraft = Omit<CreatePublication, 'workspace_id'>;

export interface ComposerPublication {
	review_state?: string;
	id: string;
	workspace_id: string;
	revision: number;
	status: string;
	renditions?: components['schemas']['PublicationResponse']['renditions'];
	/** The server-normalized draft returned when a new Publication is created. */
	draft?: PublicationDraft;
}

export interface ComposerPublicationClient {
	load(publicationId: string): Promise<{
		publication: ComposerPublication;
		draft: PublicationDraft;
	}>;
	/** The same key with the same draft answers with the publication it already made. */
	create(
		workspaceId: string,
		draft: PublicationDraft,
		idempotencyKey: string
	): Promise<ComposerPublication>;
	update(
		publicationId: string,
		expectedRevision: number,
		draft: PublicationDraft
	): Promise<ComposerPublication>;
	schedule(publicationId: string, expectedRevision: number): Promise<PublicationAction>;
	publishNow(publicationId: string, expectedRevision: number): Promise<PublicationAction>;
	retry(publicationId: string, accountId: string, targetKey?: string): Promise<PublicationAction>;
	cancel(publicationId: string, expectedRevision: number): Promise<PublicationAction>;
	delete(publicationId: string, expectedRevision: number): Promise<void>;
}

export interface ComposerEditorHandoffBinding {
	workspaceId: string;
	publicationId: string;
	revision: number;
	returnToken: string;
}

export type ComposerClientErrorCategory =
	| 'invalid'
	| 'access_denied'
	| 'not_found'
	| 'conflict'
	| 'invalid_state'
	| 'unavailable';

const composerErrorCodes = [
	'publication_request_failed',
	'publication_workspace_mismatch',
	'session_content_missing',
	'revision_conflict_unresolved',
	'editor_return_token_required',
	'editor_return_token_mismatch',
	'editor_requires_saved_publication',
	'editor_return_already_used',
	'editor_return_workspace_mismatch',
	'editor_return_publication_mismatch',
	'editor_return_revision_invalid',
	'revision_conflict_missing',
	'session_reset_pending_save',
	'session_inactive',
	'publication_revision_missing',
	'session_request_failed',
	'image_editor_return_inactive',
	'image_editor_return_workspace_mismatch',
	'editor_origin_segment_missing'
] as const;

export type ComposerErrorCode = (typeof composerErrorCodes)[number];

export class ComposerSessionError extends Error {
	constructor(readonly code: ComposerErrorCode) {
		super(code);
		this.name = 'ComposerSessionError';
	}
}

export class ComposerClientError extends Error {
	/** HTTP status and problem detail of the API response, read by `toUserMessage`. */
	status?: number;
	detail?: string;
	/** What stops the post, when it was refused on the way out. */
	issues: ValidationIssue[] = [];

	constructor(
		readonly category: ComposerClientErrorCategory,
		message: string,
		readonly currentRevision?: number,
		readonly presentationCode: ComposerErrorCode = 'publication_request_failed'
	) {
		super(message);
		this.name = 'ComposerClientError';
	}
}

export type ComposerSessionPhase =
	| 'idle'
	| 'loading'
	| 'saving'
	| 'scheduling'
	| 'publishing'
	| 'retrying'
	| 'cancelling'
	| 'deleting';

export type ComposerWorkspaceSwitchIntent = 'save' | 'discard' | 'stay';

export interface ComposerWorkspaceSwitchAdapters {
	save(): Promise<{ ok: boolean; error?: string }>;
	discard(): void;
	invalidate(): void;
	resume(): void;
}

export interface ComposerWorkspaceSwitchRequest {
	fromWorkspaceId: string;
	toWorkspaceId: string;
	toWorkspaceName: string;
	dirty: boolean;
	adapters: ComposerWorkspaceSwitchAdapters;
}

function mergeServerAssignedDraftIdentity(
	current: PublicationDraft,
	created: PublicationDraft
): PublicationDraft {
	const merged = structuredClone(current);
	const serverSegments = created.segments ?? [];
	const canonicalIDs = new Map<string, string>();
	for (const [index, segment] of (current.segments ?? []).entries()) {
		const serverID = serverSegments[index]?.id;
		if (segment.id && serverID) canonicalIDs.set(segment.id, serverID);
	}
	merged.segments = (merged.segments ?? []).map((segment, index) => {
		const serverSegment = serverSegments[index];
		return serverSegment?.id ? { ...segment, id: serverSegment.id } : segment;
	});

	const serverRenditions = created.renditions ?? [];
	merged.renditions = (merged.renditions ?? []).map((rendition) => {
		const serverRendition = serverRenditions.find(
			(candidate) =>
				candidate.social_account_id === rendition.social_account_id &&
				(candidate.target_key || 'default') === (rendition.target_key || 'default')
		);

		const serverRenditionSegments = serverRendition?.segments ?? [];
		return {
			...rendition,
			id: serverRendition?.id ?? rendition.id,
			segments: (rendition.segments ?? []).map((segment, segmentIndex) => {
				const serverSegment = serverRenditionSegments[segmentIndex];
				const sourceOverrides = segment.source_overrides?.map((source) => ({
					...source,
					publication_segment_id:
						canonicalIDs.get(source.publication_segment_id) ?? source.publication_segment_id
				}));
				return serverSegment?.id
					? {
							...segment,
							source_overrides: sourceOverrides,
							id: serverSegment.id,
							publication_segment_id:
								serverSegment.publication_segment_id ?? segment.publication_segment_id
						}
					: {
							...segment,
							source_overrides: sourceOverrides,
							publication_segment_id:
								canonicalIDs.get(segment.publication_segment_id ?? '') ??
								segment.publication_segment_id
						};
			})
		};
	});

	return merged;
}

export interface ComposerWorkspaceSwitchState {
	toWorkspaceId: string;
	toWorkspaceName: string;
	intent: Exclude<ComposerWorkspaceSwitchIntent, 'stay'> | null;
	error: string | null;
}

export interface ComposerSessionSnapshot {
	workspaceId: string;
	publicationId: string | null;
	revision: number | null;
	status: string | null;
	phase: ComposerSessionPhase;
	dirty: boolean;
	conflict: { expectedRevision: number; currentRevision: number } | null;
	validationIssues: ValidationIssue[];
	delivery: DeliveryOutcome[];
	error: string | null;
	workspaceSwitch: ComposerWorkspaceSwitchState | null;
}

const MAX_CONSUMED_EDITOR_RETURN_TOKENS = 256;
const EMPTY_VALIDATION_ISSUES: ValidationIssue[] = [];
Object.freeze(EMPTY_VALIDATION_ISSUES);
const EMPTY_DELIVERY: DeliveryOutcome[] = [];
Object.freeze(EMPTY_DELIVERY);

function cloneFrozenArray<T>(items: T[], empty: T[]): T[] {
	if (items.length === 0) return empty;
	const copy = structuredClone(items);
	Object.freeze(copy);
	return copy;
}

function createInitialSnapshot(workspaceId: string): Readonly<ComposerSessionSnapshot> {
	return Object.freeze({
		workspaceId,
		publicationId: null,
		revision: null,
		status: null,
		phase: 'idle' as const,
		dirty: false,
		conflict: null,
		validationIssues: EMPTY_VALIDATION_ISSUES,
		delivery: EMPTY_DELIVERY,
		error: null,
		workspaceSwitch: null
	});
}

export class ComposerSession {
	readonly workspaceId: string;
	readonly #client: ComposerPublicationClient;
	#draft: PublicationDraft | null = null;
	#draftVersion = 0;
	#saveTail: Promise<void> = Promise.resolve();
	#pendingSaves = 0;
	#active = true;
	#generation = 0;
	/** A create that got no answer. The server may already hold its draft. */
	#unansweredCreate: { key: string; draft: PublicationDraft } | null = null;
	#pendingWorkspaceSwitch: {
		resolve: (allowed: boolean) => void;
		adapters: ComposerWorkspaceSwitchAdapters;
	} | null = null;
	#consumedEditorReturnTokens = new Set<string>();
	#snapshot: Readonly<ComposerSessionSnapshot>;
	#listeners = new Set<(snapshot: Readonly<ComposerSessionSnapshot>) => void>();

	constructor(options: { workspaceId: string; client: ComposerPublicationClient }) {
		this.workspaceId = options.workspaceId;
		this.#client = options.client;
		this.#snapshot = createInitialSnapshot(options.workspaceId);
	}

	get snapshot(): Readonly<ComposerSessionSnapshot> {
		return this.#snapshot;
	}

	subscribe(listener: (snapshot: Readonly<ComposerSessionSnapshot>) => void): () => void {
		this.#listeners.add(listener);
		listener(this.#snapshot);
		return () => this.#listeners.delete(listener);
	}

	hydrate(loaded: Awaited<ReturnType<ComposerPublicationClient['load']>>): void {
		this.#requireActive();
		if (loaded.publication.workspace_id !== this.workspaceId) {
			throw new ComposerSessionError('publication_workspace_mismatch');
		}
		this.#draft = structuredClone(loaded.draft);
		this.#draftVersion += 1;
		this.#patch({
			publicationId: loaded.publication.id,
			revision: loaded.publication.revision,
			status: loaded.publication.status,
			dirty: false,
			conflict: null,
			validationIssues: [],
			delivery: [],
			error: null
		});
	}

	async load(publicationId: string): Promise<void> {
		this.#requireActive();
		const generation = this.#generation;
		this.#patch({ phase: 'loading', error: null });
		try {
			const loaded = await this.#client.load(publicationId);
			if (generation !== this.#generation) return;
			this.hydrate(loaded);
		} catch (cause) {
			if (generation === this.#generation) this.#patch({ error: errorMessage(cause) });
			throw cause;
		} finally {
			if (generation === this.#generation) this.#patch({ phase: 'idle' });
		}
	}

	edit(draft: PublicationDraft): void {
		this.#requireActive();
		this.#draft =
			this.#snapshot.publicationId && this.#draft
				? mergeServerAssignedDraftIdentity(draft, this.#draft)
				: structuredClone(draft);
		this.#draftVersion += 1;
		this.#patch({ dirty: true, validationIssues: [], error: null });
	}

	async save(): Promise<ComposerPublication> {
		this.#requireActive();
		if (!this.#draft) throw new ComposerSessionError('session_content_missing');
		if (this.#snapshot.conflict) {
			throw new ComposerClientError(
				'conflict',
				this.#snapshot.error || 'revision_conflict_unresolved',
				this.#snapshot.conflict.currentRevision
			);
		}
		const draft = structuredClone(this.#draft);
		const draftVersion = this.#draftVersion;
		this.#pendingSaves += 1;
		this.#patch({ phase: 'saving', error: null });
		const generation = this.#generation;
		const run = this.#saveTail.then(() => this.#persist(draft, draftVersion, generation));
		this.#saveTail = run.then(
			() => undefined,
			() => undefined
		);
		return run;
	}

	async flush(): Promise<void> {
		await this.#saveTail;
	}

	requestWorkspaceSwitch(request: ComposerWorkspaceSwitchRequest): Promise<boolean> {
		if (!this.#active || request.fromWorkspaceId !== this.workspaceId)
			return Promise.resolve(false);
		if (request.toWorkspaceId === this.workspaceId) return Promise.resolve(true);
		if (this.#pendingWorkspaceSwitch) return Promise.resolve(false);
		if (!request.dirty) {
			request.adapters.invalidate();
			this.#deactivate();
			return Promise.resolve(true);
		}

		this.#patch({
			workspaceSwitch: {
				toWorkspaceId: request.toWorkspaceId,
				toWorkspaceName: request.toWorkspaceName,
				intent: null,
				error: null
			}
		});
		return new Promise<boolean>((resolve) => {
			this.#pendingWorkspaceSwitch = { resolve, adapters: request.adapters };
		});
	}

	async decideWorkspaceSwitch(intent: ComposerWorkspaceSwitchIntent): Promise<void> {
		const pending = this.#pendingWorkspaceSwitch;
		const state = this.#snapshot.workspaceSwitch;
		if (!pending || !state || state.intent) return;

		if (intent === 'stay') {
			this.#pendingWorkspaceSwitch = null;
			this.#patch({ workspaceSwitch: null });
			pending.adapters.resume();
			pending.resolve(false);
			return;
		}

		this.#patch({ workspaceSwitch: { ...state, intent, error: null } });
		if (intent === 'discard') {
			pending.adapters.discard();
			this.#allowWorkspaceSwitch(pending);
			return;
		}

		try {
			await this.flush();
			const result = await pending.adapters.save();
			await this.flush();
			if (!result.ok) {
				this.#patch({
					workspaceSwitch: {
						...state,
						intent: null,
						error: result.error || 'session_request_failed'
					}
				});
				return;
			}
			this.#allowWorkspaceSwitch(pending);
		} catch (cause) {
			this.#patch({
				workspaceSwitch: { ...state, intent: null, error: errorMessage(cause) }
			});
		}
	}

	bindEditorHandoff(returnToken: string): ComposerEditorHandoffBinding {
		if (!returnToken.trim()) throw new ComposerSessionError('editor_return_token_required');
		if (!this.#snapshot.publicationId || this.#snapshot.revision === null) {
			throw new ComposerSessionError('editor_requires_saved_publication');
		}
		return {
			workspaceId: this.workspaceId,
			publicationId: this.#snapshot.publicationId,
			revision: this.#snapshot.revision,
			returnToken
		};
	}

	acceptEditorHandoff(binding: ComposerEditorHandoffBinding): ComposerEditorHandoffBinding {
		if (!binding.returnToken.trim()) {
			throw new ComposerSessionError('editor_return_token_required');
		}
		if (this.#consumedEditorReturnTokens.has(binding.returnToken)) {
			throw new ComposerSessionError('editor_return_already_used');
		}
		if (binding.workspaceId !== this.workspaceId) {
			throw new ComposerSessionError('editor_return_workspace_mismatch');
		}
		if (!this.#snapshot.publicationId || binding.publicationId !== this.#snapshot.publicationId) {
			throw new ComposerSessionError('editor_return_publication_mismatch');
		}
		if (!Number.isInteger(binding.revision) || binding.revision < 1) {
			throw new ComposerSessionError('editor_return_revision_invalid');
		}
		this.#recordConsumedEditorReturnToken(binding.returnToken);
		this.#patch({ revision: binding.revision, conflict: null, error: null });
		return { ...binding };
	}

	async overwriteConflict(): Promise<ComposerPublication> {
		if (!this.#snapshot.conflict) {
			throw new ComposerSessionError('revision_conflict_missing');
		}
		this.#patch({
			revision: this.#snapshot.conflict.currentRevision,
			conflict: null,
			error: null
		});
		return this.save();
	}

	async schedule(): Promise<PublicationAction> {
		this.#requireActive();
		const generation = this.#generation;
		const publication = await this.#ensureSaved();
		this.#requireGeneration(generation);
		this.#patch({ phase: 'scheduling', error: null });
		try {
			const action = await this.#client.schedule(publication.id, this.#requiredRevision());
			this.#applyAction(action, 'scheduled', generation);
			return action;
		} catch (cause) {
			if (generation === this.#generation) this.#captureClientError(cause);
			throw cause;
		} finally {
			if (generation === this.#generation) this.#patch({ phase: 'idle' });
		}
	}

	async publishNow(): Promise<PublicationAction> {
		this.#requireActive();
		const generation = this.#generation;
		const publication = await this.#ensureSaved();
		this.#requireGeneration(generation);
		this.#patch({ phase: 'publishing', error: null });
		try {
			const action = await this.#client.publishNow(publication.id, this.#requiredRevision());
			this.#applyAction(action, 'publishing', generation);
			return action;
		} catch (cause) {
			if (generation === this.#generation) this.#captureClientError(cause);
			throw cause;
		} finally {
			if (generation === this.#generation) this.#patch({ phase: 'idle' });
		}
	}

	async retry(accountId: string, targetKey?: string): Promise<PublicationAction> {
		this.#requireActive();
		const generation = this.#generation;
		const publication = await this.#ensureSaved();
		this.#requireGeneration(generation);
		this.#patch({ phase: 'retrying', error: null });
		try {
			const action = await this.#client.retry(publication.id, accountId, targetKey);
			this.#applyAction(action, this.#snapshot.status ?? 'publishing', generation);
			return action;
		} catch (cause) {
			if (generation === this.#generation) this.#captureClientError(cause);
			throw cause;
		} finally {
			if (generation === this.#generation) this.#patch({ phase: 'idle' });
		}
	}

	async cancel(): Promise<PublicationAction> {
		this.#requireActive();
		const generation = this.#generation;
		const publication = await this.#ensureSaved();
		this.#requireGeneration(generation);
		this.#patch({ phase: 'cancelling', error: null });
		try {
			const action = await this.#client.cancel(publication.id, this.#requiredRevision());
			this.#applyAction(action, 'draft', generation);
			return action;
		} catch (cause) {
			if (generation === this.#generation) this.#captureClientError(cause);
			throw cause;
		} finally {
			if (generation === this.#generation) this.#patch({ phase: 'idle' });
		}
	}

	async delete(): Promise<void> {
		this.#requireActive();
		const generation = this.#generation;
		const publication = await this.#ensureSaved();
		this.#requireGeneration(generation);
		this.#patch({ phase: 'deleting', error: null });
		try {
			await this.#client.delete(publication.id, this.#requiredRevision());
			if (generation !== this.#generation) return;
			this.#draft = null;
			this.#draftVersion += 1;
			this.#patch({
				publicationId: null,
				revision: null,
				status: 'deleted',
				dirty: false,
				conflict: null,
				validationIssues: [],
				delivery: []
			});
		} catch (cause) {
			if (generation === this.#generation) this.#captureClientError(cause);
			throw cause;
		} finally {
			if (generation === this.#generation) this.#patch({ phase: 'idle' });
		}
	}

	reset(): void {
		this.#requireActive();
		if (this.#pendingSaves > 0) {
			throw new ComposerSessionError('session_reset_pending_save');
		}
		this.#draft = null;
		this.#draftVersion += 1;
		this.#unansweredCreate = null;
		this.#snapshot = createInitialSnapshot(this.workspaceId);
		this.#notify();
	}

	async #persist(
		draft: PublicationDraft,
		draftVersion: number,
		generation: number
	): Promise<ComposerPublication> {
		try {
			const publicationID = this.#snapshot.publicationId;
			const revision = this.#snapshot.revision;
			const creating = !publicationID || revision === null;
			let publication: ComposerPublication;
			if (creating) {
				publication = await this.#create(draft, generation);
			} else {
				publication = await this.#client.update(publicationID, revision, draft);
			}
			if (creating && publication.draft && generation === this.#generation) {
				this.#draft =
					this.#draftVersion === draftVersion
						? structuredClone(publication.draft)
						: mergeServerAssignedDraftIdentity(this.#draft ?? draft, publication.draft);
			}
			if (generation === this.#generation) {
				this.#patch({
					publicationId: publication.id,
					revision: publication.revision,
					status: publication.status,
					dirty: this.#draftVersion !== draftVersion,
					conflict: null,
					error: null
				});
			}
			return publication;
		} catch (cause) {
			if (generation === this.#generation) this.#captureClientError(cause, { dirty: true });
			throw cause;
		} finally {
			this.#pendingSaves -= 1;
			if (this.#pendingSaves === 0 && generation === this.#generation)
				this.#patch({ phase: 'idle' });
		}
	}

	async #create(draft: PublicationDraft, generation: number): Promise<ComposerPublication> {
		const lost = this.#unansweredCreate;
		const attempt = lost ?? { key: crypto.randomUUID(), draft: structuredClone(draft) };
		this.#unansweredCreate = attempt;
		let created: ComposerPublication;
		try {
			created = await this.#client.create(this.workspaceId, attempt.draft, attempt.key);
		} catch (cause) {
			const refused =
				cause instanceof ComposerClientError &&
				cause.category !== 'unavailable' &&
				cause.category !== 'invalid_state';
			if (refused && this.#unansweredCreate === attempt) this.#unansweredCreate = null;
			throw cause;
		}
		if (this.#unansweredCreate === attempt) this.#unansweredCreate = null;
		if (!lost || JSON.stringify(lost.draft) === JSON.stringify(draft)) return created;

		// The draft was written further while its first answer was missing.
		if (generation === this.#generation)
			this.#patch({
				publicationId: created.id,
				revision: created.revision,
				status: created.status
			});
		const current = created.draft ? mergeServerAssignedDraftIdentity(draft, created.draft) : draft;
		const updated = await this.#client.update(created.id, created.revision, current);
		return { ...updated, draft: created.draft && current };
	}

	#allowWorkspaceSwitch(pending: {
		resolve: (allowed: boolean) => void;
		adapters: ComposerWorkspaceSwitchAdapters;
	}): void {
		if (this.#pendingWorkspaceSwitch !== pending) return;
		pending.adapters.invalidate();
		this.#deactivate();
		this.#pendingWorkspaceSwitch = null;
		this.#patch({ workspaceSwitch: null });
		pending.resolve(true);
	}

	#deactivate(): void {
		this.#active = false;
		this.#generation += 1;
	}

	#requireActive(): void {
		if (!this.#active) throw new ComposerSessionError('session_inactive');
	}

	#requireGeneration(generation: number): void {
		if (generation !== this.#generation) throw new ComposerSessionError('session_inactive');
	}

	async #ensureSaved(): Promise<ComposerPublication> {
		if (this.#snapshot.dirty || !this.#snapshot.publicationId) return this.save();
		return {
			id: this.#snapshot.publicationId,
			workspace_id: this.workspaceId,
			revision: this.#requiredRevision(),
			status: this.#snapshot.status ?? 'draft'
		};
	}

	#requiredRevision(): number {
		if (this.#snapshot.revision === null) {
			throw new ComposerSessionError('publication_revision_missing');
		}
		return this.#snapshot.revision;
	}

	#applyAction(action: PublicationAction, status: string, generation = this.#generation): void {
		if (generation !== this.#generation) return;
		this.#patch({
			status,
			revision: action.revision ?? this.#snapshot.revision,
			delivery: action.renditions ?? [],
			validationIssues: [],
			error: null,
			conflict: null
		});
	}

	#captureClientError(cause: unknown, extra: Partial<ComposerSessionSnapshot> = {}): void {
		const patch: Partial<ComposerSessionSnapshot> = {
			...extra,
			error: errorMessage(cause)
		};
		if (cause instanceof ComposerClientError && cause.issues.length > 0) {
			patch.validationIssues = cause.issues;
		}
		if (
			cause instanceof ComposerClientError &&
			cause.category === 'conflict' &&
			this.#snapshot.revision !== null &&
			cause.currentRevision !== undefined
		) {
			patch.conflict = {
				expectedRevision: this.#snapshot.revision,
				currentRevision: cause.currentRevision
			};
		}
		this.#patch(patch);
	}

	#recordConsumedEditorReturnToken(token: string): void {
		this.#consumedEditorReturnTokens.add(token);
		while (this.#consumedEditorReturnTokens.size > MAX_CONSUMED_EDITOR_RETURN_TOKENS) {
			const oldest = this.#consumedEditorReturnTokens.values().next().value;
			if (oldest === undefined) break;
			this.#consumedEditorReturnTokens.delete(oldest);
		}
	}

	#patch(patch: Partial<ComposerSessionSnapshot>): void {
		const prev = this.#snapshot;
		const conflict =
			'conflict' in patch
				? patch.conflict
					? Object.freeze({ ...patch.conflict })
					: null
				: prev.conflict;
		const workspaceSwitch =
			'workspaceSwitch' in patch
				? patch.workspaceSwitch
					? Object.freeze({ ...patch.workspaceSwitch })
					: null
				: prev.workspaceSwitch;
		const validationIssues =
			patch.validationIssues !== undefined
				? cloneFrozenArray(patch.validationIssues, EMPTY_VALIDATION_ISSUES)
				: prev.validationIssues;
		const delivery =
			patch.delivery !== undefined
				? cloneFrozenArray(patch.delivery, EMPTY_DELIVERY)
				: prev.delivery;
		this.#snapshot = Object.freeze({
			...prev,
			...patch,
			conflict,
			workspaceSwitch,
			validationIssues,
			delivery
		});
		this.#notify();
	}

	#notify(): void {
		if (this.#listeners.size === 0) return;
		const snapshot = this.#snapshot;
		for (const listener of this.#listeners) listener(snapshot);
	}
}

function errorMessage(cause: unknown): string {
	if (cause instanceof ComposerClientError) {
		return cause.message.trim() || cause.presentationCode;
	}
	if (cause instanceof ComposerSessionError) return cause.code;
	return cause instanceof Error && cause.message.trim() ? cause.message : 'session_request_failed';
}
