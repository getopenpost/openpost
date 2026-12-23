import { tick } from 'svelte';
import { MediaQuery } from 'svelte/reactivity';
import { createQuery, keepPreviousData } from '@tanstack/svelte-query';
import {
	peopleQueryKeys,
	personQueryOptions,
	type PersonMoment,
	type PersonSource
} from '@openpost/query-catalog';
import { goto } from '$app/navigation';
import { resolveAppPath } from '#lib/app-path.ts';
import { queryClient } from '#lib/query/client.ts';
import { peopleQueryAPI } from '#lib/query/people.ts';
import { hasHistory } from './person-text.ts';

/** Stays as it was while someone moves between conversations, comments and messages. */
let beside = $state(false);

const momentSource = (moment: PersonMoment): PersonSource =>
	moment.conversation_id ? { conversationId: moment.conversation_id } : { itemId: moment.id };

export const momentPath = (moment: Pick<PersonMoment, 'id' | 'conversation_id'>) =>
	moment.conversation_id
		? `/inbox/messages?conversation=${encodeURIComponent(moment.conversation_id)}`
		: `/inbox/engagement?item=${encodeURIComponent(moment.id)}`;

/**
 * Who the open conversation is with, and their history. The history sits beside the
 * conversation where there is room, and over it where there is not.
 */
export function inboxPerson(options: {
	workspaceId: () => string;
	/** Undefined when the conversation has no person to speak of. */
	source: () => PersonSource | undefined;
	/** Opens a moment on this page. False sends it to the page that can. */
	open: (moment: PersonMoment) => boolean;
}) {
	const roomy = new MediaQuery('(min-width: 88rem)');
	const source = $derived(options.source());
	const query = createQuery(() => ({
		...personQueryOptions(
			peopleQueryAPI,
			options.workspaceId(),
			source ?? { itemId: '' },
			Boolean(source)
		),
		placeholderData: keepPreviousData
	}));
	const found = $derived(source ? (query.data ?? undefined) : undefined);
	const person = $derived(query.isPlaceholderData ? undefined : found);
	/** Over the conversation it belongs to one person, so moving on closes it. */
	let over = $state('');

	const aside = $derived(roomy.current && beside && found && hasHistory(found) ? found : undefined);
	const drawer = $derived(!roomy.current && person && over === person.id ? person : undefined);

	function close() {
		if (roomy.current) beside = false;
		over = '';
		void tick().then(() =>
			document.querySelector<HTMLElement>('[data-person-facts]')?.focus({ preventScroll: true })
		);
	}

	return {
		get person() {
			return person;
		},
		get pending() {
			return Boolean(source) && !person && query.isFetching;
		},
		/** The history as a third column. */
		get aside() {
			return aside;
		},
		/** The next person is on the way, so this one is on the way out. */
		get leaving() {
			return query.isPlaceholderData;
		},
		/** The history as a panel or a drawer. */
		get drawer() {
			return drawer;
		},
		get shown() {
			return Boolean(aside || drawer);
		},
		get current() {
			return source && ('itemId' in source ? source.itemId : source.conversationId);
		},
		close,
		toggle() {
			if (aside || drawer) return close();
			if (!person || !hasHistory(person)) return;
			if (!roomy.current) {
				over = person.id;
				return;
			}
			beside = true;
			void tick().then(() =>
				document
					.querySelector<HTMLElement>('[data-inbox-history] button')
					?.focus({ preventScroll: true })
			);
		},
		openMoment(moment: PersonMoment) {
			// It is the same person, so the history has nothing to wait for.
			if (found)
				queryClient.setQueryData(
					peopleQueryKeys.person(options.workspaceId(), momentSource(moment)),
					found
				);
			over = '';
			if (!options.open(moment)) void goto(resolveAppPath(momentPath(moment)));
		}
	};
}
