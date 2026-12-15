import type { components } from '#lib/api/types.js';
import { m } from '#lib/paraglide/messages.js';
import type { ComposerIssue, ComposerIssueDestination } from './validation';

type Report = components['schemas']['PreflightResult'];

export class DraftCheck {
	private request = $state.raw<AbortController>();
	private snapshot = '';
	result = $state.raw<Report>();
	failed = $state(false);
	pending = $derived(Boolean(this.request));

	constructor(private currentSnapshot: () => string) {
		$effect(() => {
			if ((this.request || this.result || this.failed) && this.snapshot !== this.currentSnapshot())
				this.reset();
		});
		$effect(() => () => this.request?.abort());
	}

	private reset() {
		this.request?.abort();
		this.request = undefined;
		this.result = undefined;
		this.failed = false;
	}

	async run(load: (signal: AbortSignal) => Promise<Report | undefined>) {
		const snapshot = this.currentSnapshot();
		if (this.snapshot === snapshot && (this.request || this.result)) return;
		this.reset();
		this.snapshot = snapshot;
		const controller = new AbortController();
		this.request = controller;
		try {
			const result = await load(controller.signal);
			if (controller.signal.aborted || snapshot !== this.currentSnapshot()) return;
			this.result = result;
			this.failed = !result;
		} catch {
			if (!controller.signal.aborted && snapshot === this.currentSnapshot()) this.failed = true;
		} finally {
			if (this.request === controller) this.request = undefined;
		}
	}
}

export function draftIssues(
	result: Report | undefined,
	destinations: ComposerIssueDestination[]
): ComposerIssue[] {
	if (!result) return [];
	const messages = {
		missing_attachment: m.compose_missing_attachment,
		missing_first_comment: m.compose_missing_comment,
		first_comment_unsupported: m.compose_comment_unsupported,
		unfinished_placeholder: m.compose_unfinished_placeholder,
		voice_avoid_conflict: m.compose_voice_conflict,
		disclosure_review_recommended: m.compose_disclosure_review
	};
	return result.findings.map((finding, index) => ({
		id: `draft-${result.fingerprint}-${index}`,
		message: messages[finding.code](),
		severity: 'warning',
		code: finding.code,
		accountId: finding.account_id,
		targetLabel: destinations.find((account) => account.accountId === finding.account_id)?.label,
		field: finding.field,
		segmentId: finding.segment_id
	}));
}
