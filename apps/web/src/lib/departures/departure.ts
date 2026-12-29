import type { components } from '#lib/api/types.js';
import type { Destination } from '#lib/publications/destination-state.ts';
import { failureRetryAt } from '#lib/publications/failure-fix.ts';

type Publication = components['schemas']['PublicationResponse'];

/** One network's part of a post on its way out, exactly as the server last said. */
export type LaneStage =
	| 'waiting'
	| 'uploading'
	| 'posting'
	/** The network has it and is still working on it. */
	| 'accepted'
	/** The network has it and waits for the person to finish there. */
	| 'yours'
	| 'live'
	/** Refused for now. OpenPost tries again on its own. */
	| 'retrying'
	| 'failed';

export type DeparturePhase = 'idle' | 'going' | 'retrying' | 'live' | 'attention';

const LATE = 10 * 60_000;
/** A worker picks a retry up a little after it is due. Until then it is not a new failure. */
const RETRY_GRACE = 60_000;
/** The server's clock may run a little ahead of this one. */
const CLOCK_SLACK = 5_000;
const SOON = 5 * 60_000;

/** When it was meant to leave. A post sent right away has only the moment it was sent. */
export function dueAt(publication: Pick<Publication, 'scheduled_at' | 'actual_run_at'>): number {
	return Date.parse(publication.scheduled_at || publication.actual_run_at || '');
}

export function laneMedia(destination: Destination) {
	return (destination.segments ?? []).flatMap(
		(segment) => segment.output_media ?? segment.media ?? []
	);
}

export function laneStage(destination: Destination, now: number): LaneStage {
	const delivery = destination.delivery?.state;
	if (destination.status === 'failed') {
		if (failureRetryAt(destination, now)) return 'retrying';
		const due = destination.error_retryable ? Date.parse(destination.error_retry_at ?? '') : NaN;
		return now - due < RETRY_GRACE ? 'waiting' : 'failed';
	}
	if (delivery === 'live') return 'live';
	if (delivery === 'ambiguous' || delivery === 'manual_resolution') return 'failed';
	if (delivery === 'awaiting_user') return 'yours';
	if (delivery === 'processing' || delivery === 'provider_scheduled') return 'accepted';
	if (delivery === 'submitted') return 'posting';
	if (destination.status === 'publishing') {
		return laneMedia(destination).length ? 'uploading' : 'posting';
	}
	return destination.status === 'published' ? 'live' : 'waiting';
}

export function departurePhase(publication: Publication, now: number): DeparturePhase {
	const { status } = publication;
	if (status === 'draft') return 'idle';
	if (status === 'scheduled' && !(dueAt(publication) <= now + CLOCK_SLACK)) return 'idle';
	const stages = (publication.renditions ?? []).map((item) => laneStage(item, now));
	if (!stages.length) {
		if (status === 'failed') return 'attention';
		return status === 'published' ? 'live' : 'going';
	}
	if (stages.some((stage) => ['waiting', 'uploading', 'posting', 'accepted'].includes(stage)))
		return 'going';
	if (stages.some((stage) => stage === 'failed' || stage === 'yours')) return 'attention';
	return stages.includes('retrying') ? 'retrying' : 'live';
}

export function liveCount(publication: Publication, now: number) {
	const destinations = publication.renditions ?? [];
	return {
		live: destinations.filter((item) => laneStage(item, now) === 'live').length,
		total: destinations.length
	};
}

/** How soon to look again. Quick while it is being sent, slower the longer it waits. */
export function followInterval(publication: Publication, now: number): number | false {
	switch (departurePhase(publication, now)) {
		case 'going': {
			const waited = now - (dueAt(publication) || now);
			if (waited > LATE) return publication.status === 'publishing' ? 15_000 : 60_000;
			return waited < 60_000 ? 1_200 : 4_000;
		}
		case 'retrying':
		case 'attention': {
			// Nothing changes before the next try, so wait for that instead of asking.
			let next = Infinity;
			for (const item of publication.renditions ?? []) {
				const at = Date.parse(failureRetryAt(item, now));
				if (at > now && at < next) next = at;
			}
			return Number.isFinite(next) ? Math.min(60_000, Math.max(2_500, next - now + 1_000)) : false;
		}
		case 'idle':
			return publication.status === 'scheduled' && dueAt(publication) - now < SOON ? 10_000 : false;
		default:
			return false;
	}
}
