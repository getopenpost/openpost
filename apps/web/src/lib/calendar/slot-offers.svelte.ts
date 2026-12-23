import { parseDate } from '@internationalized/date';
import { todayQueryOptions, workspaceSocialSetsQueryOptions } from '@openpost/query-catalog';
import type { ScratchpadItem } from '@openpost/query-catalog';
import { createQuery } from '@tanstack/svelte-query';
import { client } from '#lib/api/client.ts';
import { workspaceScheduleToISO } from '#lib/components/compose/schedule-timezone.ts';
import { toUserMessage } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import { publicationPreviewText } from '#lib/publication-preview.ts';
import { duplicatePublicationAsDraft } from '#lib/publications/post-actions.ts';
import { queryAPI } from '#lib/query/api.ts';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent
} from '#lib/query/authorization-boundary.ts';
import { todayQueryAPI } from '#lib/query/today.ts';
import { createDraft } from '#lib/scratchpad/client.ts';
import { isInspiration } from '#lib/scratchpad/plan.ts';
import { showToast } from '#lib/toast.ts';
import type { Publication } from './calendar-item.ts';
import { planDraft } from './plan-draft.ts';

type Source =
	| { kind: 'note'; id: string; words: string; note: ScratchpadItem }
	| { kind: 'repeat'; id: string; words: string; publication: Publication };

export type SlotOffer = Source & { day: string; time: string; at: string };

interface SlotOffersOptions {
	enabled: () => boolean;
	workspaceId: () => string;
	timeZone: () => string;
	days: () => readonly string[];
	free: (day: string) => readonly string[];
	/** Notes without a post of their own. */
	notes: () => readonly ScratchpadItem[];
	onplanned: (draft: Publication, at: string) => void;
}

/** What could fill the times a plan left empty: a note, or a post worth repeating. */
export function createSlotOffers(options: SlotOffersOptions) {
	const today = createQuery(() => ({
		...todayQueryOptions(todayQueryAPI, options.workspaceId()),
		enabled: options.enabled() && Boolean(options.workspaceId())
	}));
	const sets = createQuery(() => ({
		...workspaceSocialSetsQueryOptions(queryAPI, options.workspaceId()),
		enabled: options.enabled() && Boolean(options.workspaceId())
	}));
	let used = $state.raw<readonly string[]>([]);
	let busy = $state('');
	/** One key per idea, so a second press cannot make a second draft. */
	const attempts = new Map<string, string>();

	const sources = $derived.by((): Source[] => {
		if (!options.enabled()) return [];
		const notes = options
			.notes()
			.filter(
				(note) =>
					!note.publication_id &&
					!note.planned_date &&
					!isInspiration(note) &&
					(note.draft_text || note.text).trim()
			)
			.map((note): Source => ({
				kind: 'note',
				id: note.id,
				words: (note.draft_text || note.text).trim(),
				note
			}));
		const repeats = (today.data?.repeats ?? []).map((publication): Source => ({
			kind: 'repeat',
			id: publication.id,
			words: publicationPreviewText(publication),
			publication
		}));
		return Array.from({ length: Math.max(notes.length, repeats.length) }, (_, index) => [
			...notes.slice(index, index + 1),
			...repeats.slice(index, index + 1)
		])
			.flat()
			.filter(({ id }) => !used.includes(id));
	});

	/** Where each idea was, so using one leaves the others in place. */
	let placed: ReadonlyMap<string, string> = new Map();
	/** One idea a day, on its first free time. */
	const offers = $derived.by(() => {
		const byDay = new Map<string, SlotOffer>();
		const left = [...sources];
		const open: Pick<SlotOffer, 'day' | 'time' | 'at'>[] = [];
		for (const day of options.days()) {
			const [time] = options.free(day);
			const at = time && workspaceScheduleToISO(parseDate(day), time, options.timeZone());
			if (!at) continue;
			open.push({ day, time, at });
		}
		const take = (slot: (typeof open)[number], index: number) => {
			const [source] = index < 0 ? [] : left.splice(index, 1);
			if (source) byDay.set(slot.day, { ...source, ...slot });
		};
		for (const slot of open)
			take(
				slot,
				left.findIndex(({ id }) => placed.get(id) === slot.day)
			);
		for (const slot of open) if (!byDay.has(slot.day)) take(slot, left.length ? 0 : -1);
		placed = new Map([...byDay].map(([day, { id }]) => [id, day]));
		return byDay;
	});

	async function draftFrom(
		offer: SlotOffer,
		isCurrent: () => boolean
	): Promise<Publication | null> {
		const key = attempts.get(offer.id) ?? crypto.randomUUID();
		attempts.set(offer.id, key);
		if (offer.kind === 'repeat') {
			const outcome = await duplicatePublicationAsDraft(offer.publication, {
				idempotencyKey: key,
				isCurrent
			});
			if (outcome.status === 'failed') throw new Error(outcome.message);
			return outcome.status === 'created' ? outcome.draft : null;
		}
		const accounts = (sets.data?.find((set) => set.is_default)?.accounts ?? []).map(
			(member) => member.social_account_id
		);
		const { id } = await createDraft({ ...offer.note, draft_text: offer.words }, accounts, key);
		const { data, error } = await client.GET('/publications/{id}', { params: { path: { id } } });
		if (error || !data) throw error ?? new Error(m.calendar_plan_draft_failed());
		return isCurrent() ? data : null;
	}

	return {
		get busy() {
			return busy;
		},
		on: (day: string, time: string) => {
			const offer = offers.get(day);
			return offer?.time === time ? offer : undefined;
		},
		/** Makes a draft from the idea and gives it that time. It still has to be scheduled. */
		async use(offer: SlotOffer) {
			if (busy) return;
			const session = captureQueryMutationSession();
			const workspaceId = options.workspaceId();
			const isCurrent = () =>
				queryMutationSessionIsCurrent(session) && workspaceId === options.workspaceId();
			busy = offer.id;
			try {
				const draft = await draftFrom(offer, isCurrent);
				if (!draft || !isCurrent()) return;
				used = [...used, offer.id];
				const planned = await planDraft(
					{
						id: draft.id,
						workspaceId,
						revision: draft.revision,
						title: offer.words,
						scheduledAt: ''
					},
					offer.at,
					options.timeZone()
				);
				if (planned) options.onplanned(planned, offer.at);
			} catch (cause) {
				if (isCurrent()) showToast(toUserMessage(cause, m.calendar_plan_draft_failed()), 'error');
			} finally {
				busy = '';
			}
		}
	};
}
