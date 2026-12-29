import { tick } from 'svelte';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { z } from 'zod';
import {
	peopleQueryKeys,
	type Person,
	type PersonNote,
	type Regular
} from '@openpost/query-catalog';
import { client } from '#lib/api/client.ts';
import { apiProblem, toUserMessage } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent,
	settleQueryMutationSession
} from '#lib/query/authorization-boundary.ts';
import { queryClient } from '#lib/query/client.ts';
import { KeptMap } from '#lib/kept-map.svelte.ts';
import { pendingDrafts } from '../pending-drafts.ts';

const draftNote = z.object({
	text: z.string(),
	/** The note this started from, so nobody else's words are written over unseen. */
	revision: z.number()
});

const noteDrafts = pendingDrafts((workspaceId: string) => ({
	drafts: new KeptMap(workspaceId, 'people:notes', draftNote),
	saving: new SvelteSet<string>(),
	problems: new SvelteMap<string, string>()
}));

/** Notes being written. A draft is an open field, and it survives moving on and a reload. */
export function personNotes(workspaceId: string) {
	const pending = noteDrafts(workspaceId);
	const { drafts, saving, problems } = pending.state;
	const people = peopleQueryKeys.all(workspaceId);

	function apply(personId: string, note: PersonNote | undefined) {
		const noted = <T extends Person>(person: T): T =>
			person.id === personId ? { ...person, note } : person;
		queryClient.setQueriesData<Person | null>({ queryKey: [...people, 'person'] }, (person) =>
			person ? noted(person) : person
		);
		queryClient.setQueriesData<readonly Regular[]>({ queryKey: [...people, 'regulars'] }, (list) =>
			list?.map(noted)
		);
	}

	function cancel(personId: string) {
		drafts.delete(personId);
		problems.delete(personId);
	}

	return {
		draft: (personId: string) => drafts.get(personId)?.text,
		saving: (personId: string) => saving.has(personId),
		problem: (personId: string) => problems.get(personId) ?? '',
		begin(person: Person) {
			if (drafts.has(person.id)) return;
			drafts.set(person.id, {
				text: person.note?.text ?? '',
				revision: person.note?.revision ?? 0
			});
		},
		write(personId: string, text: string) {
			const draft = drafts.get(personId);
			if (draft && !saving.has(personId)) drafts.set(personId, { ...draft, text });
		},
		cancel,
		/** `latest` reads the person again after someone else turned out to have changed the note. */
		async save(person: Person, latest: () => Person | undefined): Promise<boolean> {
			const draft = drafts.get(person.id);
			if (!draft || saving.has(person.id)) return false;
			const text = draft.text.trim();
			if (text === (person.note?.text ?? '')) {
				cancel(person.id);
				return true;
			}
			const session = captureQueryMutationSession();
			const release = pending.retain();
			saving.add(person.id);
			problems.delete(person.id);
			try {
				const result = await client.PUT('/people/{person_id}/note', {
					params: { path: { person_id: person.id } },
					body: { workspace_id: workspaceId, text, expected_revision: draft.revision }
				});
				if (!settleQueryMutationSession(session, result.response)) return false;
				if (result.response.status === 409) {
					await queryClient.invalidateQueries({ queryKey: people });
					await tick();
					if (!queryMutationSessionIsCurrent(session)) return false;
					const current = latest();
					if (current?.id !== person.id) {
						problems.set(person.id, m.people_note_failed());
						return false;
					}
					const note = current.note;
					drafts.set(person.id, { text: draft.text, revision: note?.revision ?? 0 });
					problems.set(
						person.id,
						note ? m.people_note_changed({ note: note.text }) : m.people_note_removed()
					);
					return false;
				}
				if (result.error) throw apiProblem(result);
				apply(person.id, result.data?.note);
				cancel(person.id);
				return true;
			} catch (cause) {
				problems.set(person.id, toUserMessage(cause, m.people_note_failed()));
				return false;
			} finally {
				saving.delete(person.id);
				release();
			}
		}
	};
}

export type PersonNotes = ReturnType<typeof personNotes>;
