import { describe, expect, it } from 'vitest';
import {
	ComposerClientError,
	ComposerSession,
	type ComposerPublication,
	type ComposerPublicationClient,
	type ComposerWorkspaceSwitchRequest,
	type PublicationDraft
} from './session';

function draft(sourceText: string): PublicationDraft {
	return {
		title: '',
		creation_preset: 'post',
		content_profile: 'short_text',
		source_text: sourceText,
		metadata: {},
		segments: [{ id: 'segment-1', body: sourceText, media: [] }],
		renditions: [
			{
				social_account_id: 'account-1',
				profile: 'post',
				output_profile: 'bluesky.post',
				body: sourceText,
				media: [],
				segments: [{ publication_segment_id: 'segment-1', body: sourceText, media: [] }]
			}
		]
	};
}

function sessionWith(overrides: Partial<ComposerPublicationClient> = {}) {
	const unavailable = async () => {
		throw new Error('Unexpected composer client call.');
	};
	return new ComposerSession({
		workspaceId: 'workspace-1',
		client: {
			load: unavailable,
			create: unavailable,
			update: unavailable,
			schedule: unavailable,
			publishNow: unavailable,
			retry: unavailable,
			cancel: unavailable,
			delete: unavailable,
			...overrides
		}
	});
}

function publication(revision: number, workspaceId = 'workspace-1'): ComposerPublication {
	return { id: 'publication-1', workspace_id: workspaceId, revision, status: 'draft' };
}

function revisionedClient(server: { revision: number }): Partial<ComposerPublicationClient> {
	return {
		async load(id) {
			return {
				publication: { ...publication(server.revision), id },
				draft: draft('Shared')
			};
		},
		async update(id, expectedRevision) {
			if (expectedRevision !== server.revision) {
				throw new ComposerClientError('conflict', 'Revision conflict', server.revision);
			}
			server.revision += 1;
			return { ...publication(server.revision), id };
		}
	};
}

function quietSwitchAdapters() {
	return {
		save: async () => ({ ok: true }),
		discard: () => undefined,
		invalidate: () => undefined,
		resume: () => undefined
	};
}

function cleanSwitch(fromWorkspaceId = 'workspace-1'): ComposerWorkspaceSwitchRequest {
	return {
		fromWorkspaceId,
		toWorkspaceId: 'workspace-2',
		toWorkspaceName: 'Second Workspace',
		dirty: false,
		adapters: quietSwitchAdapters()
	};
}

describe('ComposerSession', () => {
	it('keeps one draft when the answer to its first save is lost', async () => {
		const stored = new Map<string, PublicationDraft>();
		let online = false;
		let latest = '';
		const session = sessionWith({
			async create(workspaceId, input, key) {
				// The same key with the same words answers with the draft it already made.
				if (!stored.has(key)) stored.set(key, structuredClone(input));
				expect(input).toEqual(stored.get(key));
				if (!online) throw new TypeError('Failed to fetch');
				return { ...publication(1, workspaceId), draft: stored.get(key) };
			},
			async update(id, expectedRevision, input) {
				expect(expectedRevision).toBe(1);
				latest = input.source_text ?? '';
				return { ...publication(2), id };
			}
		});

		session.edit(draft('First words'));
		await expect(session.save()).rejects.toThrow('Failed to fetch');
		session.edit(draft('First words, and more'));
		online = true;
		await session.save();

		expect(stored.size).toBe(1);
		expect(latest).toBe('First words, and more');
		expect(session.snapshot).toMatchObject({
			publicationId: 'publication-1',
			revision: 2,
			dirty: false,
			error: null
		});
	});

	it('starts over after the server refuses a first save', async () => {
		const keys: string[] = [];
		const session = sessionWith({
			async create(workspaceId, _input, key) {
				keys.push(key);
				if (keys.length === 1) throw new ComposerClientError('invalid', 'Too long');
				return publication(1, workspaceId);
			}
		});

		session.edit(draft('Too long'));
		await expect(session.save()).rejects.toThrow('Too long');
		session.edit(draft('Short'));
		await session.save();

		expect(new Set(keys).size).toBe(2);
	});

	it('owns a dirty Workspace switch until the user stays', async () => {
		const resumed: string[] = [];
		const session = sessionWith();
		const decision = session.requestWorkspaceSwitch({
			fromWorkspaceId: 'workspace-1',
			toWorkspaceId: 'workspace-2',
			toWorkspaceName: 'Second Workspace',
			dirty: true,
			adapters: {
				...quietSwitchAdapters(),
				resume: () => resumed.push('autosave')
			}
		});

		expect(session.snapshot.workspaceSwitch).toEqual({
			toWorkspaceId: 'workspace-2',
			toWorkspaceName: 'Second Workspace',
			intent: null,
			error: null
		});
		await session.decideWorkspaceSwitch('stay');

		await expect(decision).resolves.toBe(false);
		expect(session.snapshot.workspaceSwitch).toBeNull();
		expect(resumed).toEqual(['autosave']);
		expect(session.snapshot.workspaceId).toBe('workspace-1');
	});

	it('flushes saves before allowing a Workspace switch and invalidates the old session', async () => {
		const order: string[] = [];
		const createStarted = Promise.withResolvers<void>();
		const releaseCreate = Promise.withResolvers<void>();
		const session = sessionWith({
			async create(workspaceId) {
				order.push('create');
				createStarted.resolve();
				await releaseCreate.promise;
				return publication(1, workspaceId);
			}
		});
		session.edit(draft('Save before switching'));
		const saving = session.save();
		await createStarted.promise;
		const decision = session.requestWorkspaceSwitch({
			fromWorkspaceId: 'workspace-1',
			toWorkspaceId: 'workspace-2',
			toWorkspaceName: 'Second Workspace',
			dirty: true,
			adapters: {
				save: async () => {
					order.push('save');
					return { ok: true };
				},
				discard: () => order.push('discard'),
				invalidate: () => order.push('invalidate'),
				resume: () => order.push('resume')
			}
		});

		const switching = session.decideWorkspaceSwitch('save');
		await Promise.resolve();
		expect(order).toEqual(['create']);
		releaseCreate.resolve();
		await Promise.all([saving, switching]);

		await expect(decision).resolves.toBe(true);
		expect(order).toEqual(['create', 'save', 'invalidate']);
		expect(session.snapshot.workspaceId).toBe('workspace-1');
		expect(() => session.edit(draft('Wrong Workspace'))).toThrow('session_inactive');
	});

	it('keeps a failed switch save pending before one ordered discard', async () => {
		const order: string[] = [];
		const session = sessionWith();
		const decision = session.requestWorkspaceSwitch({
			fromWorkspaceId: 'workspace-1',
			toWorkspaceId: 'workspace-2',
			toWorkspaceName: 'Second Workspace',
			dirty: true,
			adapters: {
				save: async () => ({
					ok: false,
					error: 'Save the draft before switching.'
				}),
				discard: () => order.push('discard'),
				invalidate: () => order.push('invalidate'),
				resume: () => order.push('resume')
			}
		});

		await session.decideWorkspaceSwitch('save');
		expect(session.snapshot.workspaceSwitch).toMatchObject({
			intent: null,
			error: 'Save the draft before switching.'
		});
		await session.decideWorkspaceSwitch('discard');

		await expect(decision).resolves.toBe(true);
		expect(order).toEqual(['discard', 'invalidate']);
	});

	it('rejects a switch that does not originate in the active session Workspace', async () => {
		const session = sessionWith();

		await expect(session.requestWorkspaceSwitch(cleanSwitch('workspace-9'))).resolves.toBe(false);
		expect(session.snapshot.workspaceId).toBe('workspace-1');
	});

	it('ignores a load that completes after Workspace deactivation', async () => {
		const load = Promise.withResolvers<Awaited<ReturnType<ComposerPublicationClient['load']>>>();
		const loading = sessionWith({ load: () => load.promise });
		const pendingLoad = loading.load('publication-1');
		await loading.requestWorkspaceSwitch(cleanSwitch());
		load.resolve({ publication: publication(4), draft: draft('Late load') });
		await pendingLoad;
		expect(loading.snapshot.publicationId).toBeNull();
	});

	it('keeps what the server refused until the draft changes', async () => {
		const issue = {
			code: 'unsupported_setting',
			fallback_message: 'url is not supported for Threads thread',
			message: 'url is not supported for Threads thread',
			severity: 'error',
			scope: 'rendition',
			scope_id: 'account-1'
		};
		const refusal = new ComposerClientError('invalid', issue.message);
		refusal.issues = [issue];
		const session = sessionWith({
			create: async (workspaceId) => publication(1, workspaceId),
			schedule: async () => {
				throw refusal;
			}
		});

		session.edit(draft('Read https://example.com'));
		await expect(session.schedule()).rejects.toBe(refusal);
		expect(session.snapshot.validationIssues).toEqual([issue]);
		session.edit(draft('Corrected post without the URL'));

		expect(session.snapshot.validationIssues).toEqual([]);
	});

	it.each(['schedule', 'publishNow', 'retry', 'cancel', 'delete'] as const)(
		'ignores a late %s completion after Workspace deactivation',
		async (operation) => {
			const started = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			function waitForRelease() {
				started.resolve();
				return release.promise;
			}
			const client: Partial<ComposerPublicationClient> = {};
			if (operation === 'delete') {
				client.delete = waitForRelease;
			} else {
				client[operation] = async () => {
					await waitForRelease();
					return {
						message: 'Done',
						publication_id: 'publication-1',
						revision: 2,
						renditions: []
					};
				};
			}
			const session = sessionWith(client);
			session.hydrate({ publication: publication(1), draft: draft('Pending action') });
			const pending = operation === 'retry' ? session.retry('account-1') : session[operation]();
			await started.promise;
			await session.requestWorkspaceSwitch(cleanSwitch());
			release.resolve();
			await pending;

			expect(session.snapshot).toMatchObject({
				publicationId: 'publication-1',
				revision: 1,
				status: 'draft',
				delivery: []
			});
		}
	);

	it('keeps server-assigned segment identity for the first edit after creation', async () => {
		const firstDraft: PublicationDraft = {
			...draft('First idea'),
			segments: [{ body: 'First idea', media: [] }]
		};
		const updates: PublicationDraft[] = [];
		const session = sessionWith({
			async create(workspaceId, input) {
				const [segment] = input.segments ?? [];
				if (!segment) throw new Error('Test draft has no segment.');
				return {
					...publication(1, workspaceId),
					draft: {
						...input,
						segments: [{ ...segment, id: 'server-segment-1' }]
					}
				};
			},
			async update(_publicationID, _revision, input) {
				updates.push(input);
				return publication(2);
			}
		});

		session.edit(firstDraft);
		await session.save();
		session.edit({
			...firstDraft,
			source_text: 'Second idea',
			segments: [{ body: 'Second idea', media: [] }]
		});
		await session.save();

		expect(updates).toHaveLength(1);
		expect(updates[0].segments?.[0]?.id).toBe('server-segment-1');
	});

	it('binds a newly added destination and its follow-up to the saved canonical source', async () => {
		const updates: PublicationDraft[] = [];
		const session = sessionWith({
			async update(_id, _revision, input) {
				updates.push(input);
				return publication(2);
			}
		});
		session.hydrate({ publication: publication(1), draft: draft('Shared text') });
		const edited = draft('Shared text with an attachment');
		edited.segments = [
			{
				id: 'legacy-segment:publication-1:0',
				body: edited.source_text,
				media: []
			}
		];
		edited.renditions = [
			{
				social_account_id: 'new-account',
				output_profile: 'instagram.story',
				format_locked: true,
				segments: [
					{
						publication_segment_id: 'legacy-segment:publication-1:0',
						body: edited.source_text,
						media: []
					},
					{
						publication_segment_id: 'legacy-segment:publication-1:0',
						body: 'Independent first comment',
						media: []
					}
				]
			}
		];
		session.edit(edited);
		await session.save();
		expect(updates[0].segments?.[0].id).toBe('segment-1');
		expect(
			updates[0].renditions?.[0].segments?.map((segment) => segment.publication_segment_id)
		).toEqual(['segment-1', 'segment-1']);
		expect(updates[0].renditions?.[0].id).toBeUndefined();
	});

	it('serializes queued saves and sends the last accepted revision', async () => {
		const createResult = Promise.withResolvers<ComposerPublication>();
		const calls: string[] = [];
		const session = sessionWith({
			async create() {
				calls.push('create');
				return createResult.promise;
			},
			async update(_id, revision, input) {
				calls.push(`update:${revision}:${input.source_text}`);
				return publication(2);
			}
		});

		session.edit(draft('First'));
		const firstSave = session.save();
		session.edit(draft('Second'));
		const secondSave = session.save();
		await Promise.resolve();
		expect(calls).toEqual(['create']);

		createResult.resolve(publication(1));
		await Promise.all([firstSave, secondSave]);

		expect(calls).toEqual(['create', 'update:1:Second']);
		expect(session.snapshot).toMatchObject({
			revision: 2,
			dirty: false,
			phase: 'idle'
		});
	});

	it('keeps a failed save dirty and retries it from the last accepted revision', async () => {
		let attempts = 0;
		const session = sessionWith({
			create: async (workspaceId) => publication(1, workspaceId),
			async update(_id, revision) {
				attempts += 1;
				expect(revision).toBe(1);
				if (attempts === 1) throw new ComposerClientError('unavailable', 'Network unavailable');
				return publication(2);
			}
		});
		session.edit(draft('First'));
		await session.save();
		session.edit(draft('Changed'));

		await expect(session.save()).rejects.toThrow('Network unavailable');
		expect(session.snapshot).toMatchObject({
			revision: 1,
			dirty: true,
			error: 'Network unavailable'
		});

		await session.save();
		expect(session.snapshot).toMatchObject({
			revision: 2,
			dirty: false,
			error: null
		});
	});

	it('enters an explicit conflict state when another session accepts a revision first', async () => {
		const server = { revision: 1 };
		const client = revisionedClient(server);
		const first = sessionWith(client);
		const second = sessionWith(client);
		await Promise.all([first.load('publication-1'), second.load('publication-1')]);

		first.edit(draft('First tab'));
		await first.save();
		second.edit(draft('Second tab'));
		await expect(second.save()).rejects.toThrow('Revision conflict');

		expect(second.snapshot.conflict).toEqual({
			expectedRevision: 1,
			currentRevision: 2
		});
		expect(second.snapshot).toMatchObject({
			revision: 1,
			dirty: true,
			phase: 'idle'
		});
		await expect(second.save()).rejects.toThrow('Revision conflict');
		expect(server.revision).toBe(2);
		await second.overwriteConflict();
		expect(second.snapshot).toMatchObject({
			revision: 3,
			conflict: null,
			dirty: false
		});
	});

	it('binds an editor return to its Workspace, Publication, revision, and one-time token', async () => {
		const session = sessionWith({
			create: async (workspaceId) => publication(4, workspaceId)
		});
		session.edit(draft('Open in editor'));
		await session.save();

		const binding = session.bindEditorHandoff('return-token');
		expect(binding).toEqual({
			workspaceId: 'workspace-1',
			publicationId: 'publication-1',
			revision: 4,
			returnToken: 'return-token'
		});
		expect(session.acceptEditorHandoff(binding)).toEqual(binding);
		expect(() => session.acceptEditorHandoff(binding)).toThrow('editor_return_already_used');
	});

	it('fails editor returns closed when their Workspace or Publication binding changes', async () => {
		const session = sessionWith({
			create: async (workspaceId) => publication(2, workspaceId)
		});
		session.edit(draft('Bound editor'));
		await session.save();

		expect(() =>
			session.acceptEditorHandoff({
				workspaceId: 'workspace-2',
				publicationId: 'publication-1',
				revision: 2,
				returnToken: 'workspace-token'
			})
		).toThrow('editor_return_workspace_mismatch');
		expect(() =>
			session.acceptEditorHandoff({
				workspaceId: 'workspace-1',
				publicationId: 'publication-2',
				revision: 2,
				returnToken: 'publication-token'
			})
		).toThrow('editor_return_publication_mismatch');
	});

	it('restores the handoff revision so a stale return uses the normal save conflict path', async () => {
		const session = sessionWith(revisionedClient({ revision: 4 }));
		await session.load('publication-1');

		session.acceptEditorHandoff({
			workspaceId: 'workspace-1',
			publicationId: 'publication-1',
			revision: 3,
			returnToken: 'stale-token'
		});
		session.edit(draft('Returned editor change'));

		await expect(session.save()).rejects.toThrow('Revision conflict');
		expect(session.snapshot.conflict).toEqual({
			expectedRevision: 3,
			currentRevision: 4
		});
	});

	it('shares a frozen immutable snapshot reference across reads without cloning', async () => {
		const issue = {
			code: 'unsupported_setting',
			fallback_message: 'Original issue',
			message: 'Original issue',
			severity: 'error',
			scope: 'rendition',
			scope_id: 'account-1'
		};
		const refusal = new ComposerClientError('invalid', issue.message);
		refusal.issues = [issue];
		const session = sessionWith({
			create: async (workspaceId) => publication(1, workspaceId),
			schedule: async () => {
				throw refusal;
			}
		});

		const initial = session.snapshot;
		expect(session.snapshot).toBe(initial);
		expect(Object.isFrozen(initial)).toBe(true);
		expect(Object.isFrozen(initial.validationIssues)).toBe(true);
		expect(Object.isFrozen(initial.delivery)).toBe(true);

		session.edit(draft('Check immutability'));
		const afterEdit = session.snapshot;
		expect(afterEdit).not.toBe(initial);
		expect(session.snapshot).toBe(afterEdit);

		await expect(session.schedule()).rejects.toBe(refusal);
		const afterRefusal = session.snapshot;
		expect(Object.isFrozen(afterRefusal)).toBe(true);
		expect(Object.isFrozen(afterRefusal.validationIssues)).toBe(true);
		// Mutating the caller's issue array/object afterwards does not corrupt session state.
		issue.message = 'Mutated externally';
		refusal.issues.push({ ...issue, code: 'extra' });
		expect(session.snapshot.validationIssues).toHaveLength(1);
		expect(session.snapshot.validationIssues[0]?.message).toBe('Original issue');
	});

	it('bounds consumed editor return tokens by evicting the oldest entries past 256', async () => {
		const session = sessionWith({
			create: async (workspaceId) => publication(1, workspaceId)
		});
		session.edit(draft('Long-running session'));
		await session.save();

		for (let i = 1; i <= 257; i += 1) {
			session.acceptEditorHandoff({
				workspaceId: 'workspace-1',
				publicationId: 'publication-1',
				revision: i,
				returnToken: `token-${i}`
			});
		}

		// Tokens 2..257 remain rejected, while token-1 was evicted when the 257th token arrived.
		expect(() =>
			session.acceptEditorHandoff({
				workspaceId: 'workspace-1',
				publicationId: 'publication-1',
				revision: 258,
				returnToken: 'token-2'
			})
		).toThrow('editor_return_already_used');
		expect(() =>
			session.acceptEditorHandoff({
				workspaceId: 'workspace-1',
				publicationId: 'publication-1',
				revision: 258,
				returnToken: 'token-257'
			})
		).toThrow('editor_return_already_used');
		expect(
			session.acceptEditorHandoff({
				workspaceId: 'workspace-1',
				publicationId: 'publication-1',
				revision: 258,
				returnToken: 'token-1'
			}).returnToken
		).toBe('token-1');
	});
});
