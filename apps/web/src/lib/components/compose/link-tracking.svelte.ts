import { toast } from 'svelte-sonner';
import { SvelteMap } from 'svelte/reactivity';
import type { SocialAccount } from '#lib/api/client.ts';
import { toUserMessage } from '#lib/errors.ts';
import { m } from '#lib/paraglide/messages.js';
import {
	captureQueryMutationSession,
	queryMutationSessionIsCurrent
} from '#lib/query/authorization-boundary.ts';
import { readLocalStorage, writeLocalStorage } from '#lib/safe-storage.ts';
import { dismissToast, showToast } from '#lib/toast.ts';
import {
	createLinks,
	getLibrary,
	type TrackedLinkInput,
	type TrackedLinkLibrary
} from '#lib/query/tracked-links.ts';
import { domainChoices } from '#lib/tracked-links/format.ts';
import { applyUTM, readUTM, UTM_FIELDS, type UTMValues } from '#lib/tracked-links/utm.ts';
import { getPlatformKey } from '#lib/utils.ts';
import type { PostItem } from './draft-utils';
import {
	linkEligibility,
	linkRanges,
	linkSite,
	overlapsMention,
	remapLinkRange,
	validTrackedLinks,
	type ComposerTrackedLink,
	type LinkEligibility,
	type LinkRange
} from './tracked-links';

/** `null` is the shared text; an account ID is that account's own version. */
export type LinkScope = string | null;

export interface LinkTrackingHost {
	posts: PostItem[];
	readonly selectedWorkspaceId: string;
	readonly selectedAccounts: SocialAccount[];
	readonly actorId: string;
	/** False while the post is being sent or after the composer closes. */
	readonly editable: boolean;
	/** The account's own text, or null while it follows the shared text. */
	getVariantContent: (accountId: string, postKey: string) => string | null;
	/** True when the account publishes a separate caption instead of this text. */
	usesSeparateCaption: (accountId: string) => boolean;
	onTracked: () => void;
}

export interface LinkTrackingAPI {
	getLibrary: (workspaceId: string) => Promise<TrackedLinkLibrary>;
	createLinks: typeof createLinks;
}

export interface LinkRow extends LinkRange {
	eligibility: LinkEligibility;
	accounts: { account: SocialAccount; link?: ComposerTrackedLink }[];
}

export interface TrackRequest {
	postKey: string;
	scope: LinkScope;
	/** Byte offsets of the chosen URLs, as they are when the request is made. */
	ranges: LinkRange[];
	accountIds: string[];
	shared?: boolean;
	domain: string;
	campaign?: string;
	utm?: UTMValues;
}

interface Anchor extends LinkRange {
	/** Stays the same while the range moves with the text. */
	id: number;
	postKey: string;
	scope: LinkScope;
}

interface RowChoice extends LinkRange {
	postKey: string;
	scope: LinkScope;
	chosen: boolean;
}

interface SavedLink {
	postKey: string;
	accountId: string;
	url: string;
	linkId: string;
	shortUrl: string;
}

const TOAST_ID = 'composer-link-tracking';
const TRACKED_TOAST_ID = 'composer-link-tracked';
// Captions on these networks show a URL as plain text, so nobody can click it.
const PLAIN_TEXT_CAPTIONS = new Set(['instagram', 'tiktok']);

export const linksAreClickable = (account: SocialAccount) =>
	!PLAIN_TEXT_CAPTIONS.has(getPlatformKey(account.platform));

/** Adds UTM tags without replacing a tag the address already has. */
export function taggedDestination(url: string, utm?: UTMValues): string {
	if (!utm || !UTM_FIELDS.some((field) => utm[field].trim())) return url;
	const merged = readUTM(url);
	for (const field of UTM_FIELDS) merged[field] ||= utm[field];
	return applyUTM(url, merged);
}

/**
 * Optional click tracking for URLs in the composer. Pasting only offers it;
 * links are created when someone asks, and the authored text never changes.
 */
export class ComposerLinkTracking {
	library = $state.raw<TrackedLinkLibrary | null>(null);
	libraryError = $state('');
	error = $state('');
	busy = $state(false);
	dialog = $state.raw<{ postKey: string; scope: LinkScope } | null>(null);

	private readonly host: LinkTrackingHost;
	private readonly api: LinkTrackingAPI;
	private libraryWorkspace = $state('');
	private askOverrides = new SvelteMap<string, boolean>();
	/** Explicit choices in Links, kept for this draft while the dialog closes and reopens. */
	private choices = new SvelteMap<string, boolean>();
	/** URL choices follow their range, so an identical copy typed earlier does not take them. */
	private rowChoices = $state.raw<RowChoice[]>([]);
	private suggested: Anchor[] = [];
	private pending: Anchor[] = [];
	private saved: SavedLink[] = [];
	private requestIds = new Map<string, string>();
	private anchorId = 0;
	private offersLoading = 0;

	constructor(host: LinkTrackingHost, api: LinkTrackingAPI = { getLibrary, createLinks }) {
		this.host = host;
		this.api = api;
	}

	private get preferenceKey() {
		return `openpost:links-ask-on-paste:${this.host.actorId}:${this.host.selectedWorkspaceId}`;
	}

	get askOnPaste(): boolean {
		return (
			this.askOverrides.get(this.preferenceKey) ?? readLocalStorage(this.preferenceKey) !== '0'
		);
	}

	set askOnPaste(value: boolean) {
		this.askOverrides.set(this.preferenceKey, value);
		writeLocalStorage(this.preferenceKey, value ? '1' : '0');
		if (!value) this.dismissSuggestion();
	}

	get domains(): string[] {
		return this.libraryWorkspace === this.host.selectedWorkspaceId
			? domainChoices(this.library ?? undefined).map(({ hostname }) => hostname)
			: [];
	}

	private get managedHosts(): string[] {
		const library = this.libraryWorkspace === this.host.selectedWorkspaceId ? this.library : null;
		return library
			? [...library.domains.map((domain) => domain.hostname), library.default_domain].filter(
					Boolean
				)
			: [];
	}

	loadLibrary = async (): Promise<boolean> => {
		const workspaceId = this.host.selectedWorkspaceId;
		this.libraryError = '';
		try {
			const library = await this.api.getLibrary(workspaceId);
			if (workspaceId !== this.host.selectedWorkspaceId) return false;
			this.library = library;
			this.libraryWorkspace = workspaceId;
			return true;
		} catch (cause) {
			if (workspaceId === this.host.selectedWorkspaceId)
				this.libraryError = toUserMessage(cause, m.compose_links_load_failed());
			return false;
		}
	};

	private post = (postKey: string) => this.host.posts.find((post) => post.key === postKey);

	private scopeBody(postKey: string, scope: LinkScope): string | null {
		const post = this.post(postKey);
		if (!post) return null;
		return scope ? (this.host.getVariantContent(scope, postKey) ?? post.content) : post.content;
	}

	get hasSeparateCaptions() {
		return this.host.selectedAccounts.some((account) => this.host.usesSeparateCaption(account.id));
	}

	/** Selected accounts that publish this exact text. */
	scopeAccounts(postKey: string, scope: LinkScope): SocialAccount[] {
		return this.host.selectedAccounts.filter(
			(account) =>
				!this.host.usesSeparateCaption(account.id) &&
				(scope ? account.id === scope : this.host.getVariantContent(account.id, postKey) === null)
		);
	}

	rows(postKey: string, scope: LinkScope): LinkRow[] {
		const post = this.post(postKey);
		const body = this.scopeBody(postKey, scope);
		const ranges = body ? linkRanges(body) : [];
		if (!post || !body || !ranges.length) return [];
		const accounts = this.scopeAccounts(postKey, scope).map((account) => ({
			account,
			links: validTrackedLinks(body, post.trackedLinks, account.id)
		}));
		const own = scope !== null && this.host.getVariantContent(scope, postKey) !== null;
		// An account's own mentions live with its version, and the projection checks those.
		const mentions = own ? undefined : post.mentions?.spans;
		return ranges
			.filter((range) => !overlapsMention(range, mentions))
			.map((range) => ({
				...range,
				eligibility: linkEligibility(range.url, this.managedHosts),
				accounts: accounts.map(({ account, links }) => ({
					account,
					link: links.find((link) => link.start === range.start)
				}))
			}));
	}

	private isRowChoice(choice: RowChoice, row: LinkRange, postKey: string, scope: LinkScope) {
		return (
			choice.postKey === postKey &&
			choice.scope === scope &&
			choice.start === row.start &&
			choice.url === row.url
		);
	}

	/** Only a lone untracked URL is chosen for you; several need a deliberate choice. */
	rowChosen(rows: LinkRow[], row: LinkRow, postKey: string, scope: LinkScope): boolean {
		return (
			this.rowChoices.find((choice) => this.isRowChoice(choice, row, postKey, scope))?.chosen ??
			(row.eligibility === 'ready' &&
				!row.accounts.some(({ link }) => link) &&
				rows.filter((item) => item.eligibility === 'ready').length === 1)
		);
	}

	chooseRow(_rows: LinkRow[], row: LinkRow, postKey: string, scope: LinkScope, chosen: boolean) {
		this.rowChoices = [
			...this.rowChoices.filter((choice) => !this.isRowChoice(choice, row, postKey, scope)),
			{ url: row.url, start: row.start, end: row.end, postKey, scope, chosen }
		];
	}

	accountChosen(account: SocialAccount, postKey: string, scope: LinkScope): boolean {
		return (
			this.choices.get(JSON.stringify(['account', postKey, scope, account.id])) ??
			linksAreClickable(account)
		);
	}

	chooseAccount(account: SocialAccount, postKey: string, scope: LinkScope, chosen: boolean) {
		this.choices.set(JSON.stringify(['account', postKey, scope, account.id]), chosen);
	}

	/** Keeps offers and unfinished requests on the URL they were made for. */
	textChanged = (postKey: string, scope: LinkScope, before: string, after: string) => {
		const follow = <T extends Anchor | RowChoice>(anchors: T[]) =>
			anchors.flatMap((anchor) =>
				anchor.postKey === postKey && anchor.scope === scope
					? (remapLinkRange(before, after, anchor) ?? [])
					: anchor
			);
		this.pending = follow(this.pending);
		this.rowChoices = follow(this.rowChoices);
		if (!this.suggested.length) return;
		this.suggested = follow(this.suggested);
		if (!this.suggested.length) this.dismissSuggestion();
	};

	dismissSuggestion = () => {
		if (this.suggested.length || this.offerIsVisible()) dismissToast(TOAST_ID);
		this.suggested = [];
	};

	/** Stops offers and forgets this draft's links, for a new draft or Workspace. */
	reset = () => {
		this.dismissSuggestion();
		this.pending = [];
		this.saved = [];
		this.choices.clear();
		this.rowChoices = [];
		this.requestIds.clear();
		this.library = null;
		this.libraryWorkspace = '';
		this.dialog = null;
		this.error = '';
	};

	private offerIsVisible() {
		return toast.getActiveToasts().some((item) => item.id === TOAST_ID);
	}

	/** `start` and `end` are string offsets of the text the editor just inserted. */
	pasted = async (postKey: string, scope: LinkScope, start: number, end: number) => {
		if (!this.askOnPaste || !this.host.editable) return;
		const body = this.scopeBody(postKey, scope);
		if (body === null) return;
		const bytes = (value: string) => new TextEncoder().encode(value).length;
		const from = bytes(body.slice(0, start));
		const to = bytes(body.slice(0, end));
		const anchors: Anchor[] = this.rows(postKey, scope)
			.filter(
				(row) =>
					row.start >= from &&
					row.end <= to &&
					row.eligibility === 'ready' &&
					!row.accounts.some(({ link }) => link)
			)
			.map(({ url, start, end }) => ({ id: ++this.anchorId, url, start, end, postKey, scope }));
		if (!anchors.length) return;
		// A dismissed offer is not repeated; one still on screen grows instead.
		const kept = this.offersLoading || this.offerIsVisible() ? this.suggested : [];
		this.suggested = [...kept, ...anchors];
		const workspaceId = this.host.selectedWorkspaceId;
		if (!this.domains.length) {
			this.offersLoading += 1;
			const loaded = await this.loadLibrary();
			this.offersLoading -= 1;
			if (!loaded) {
				this.suggested = [];
				return;
			}
		}
		if (workspaceId !== this.host.selectedWorkspaceId || !this.host.editable) return;
		this.suggested = this.suggested.filter(
			(anchor) => linkEligibility(anchor.url, this.managedHosts) === 'ready'
		);
		this.offer();
	};

	private offer() {
		const domain = this.library?.default_domain;
		const [first, ...more] = this.suggested;
		if (!first || !this.domains.length) {
			this.suggested = [];
			return;
		}
		const matching = this.scopeAccounts(first.postKey, first.scope);
		const accounts = matching.filter(linksAreClickable);
		const review = () => {
			const picked = this.suggested
				.filter((anchor) => anchor.postKey === first.postKey && anchor.scope === first.scope)
				.map((anchor) => anchor.start);
			this.suggested = [];
			this.open(first.postKey, first.scope, picked);
		};
		const options = { id: TOAST_ID, duration: 12_000, closeButton: true };
		if (this.host.selectedAccounts.length === 0) {
			showToast(m.compose_links_offer_unassigned(), 'neutral', {
				...options,
				description: linkSite(first.url),
				actionLabel: m.social_set_select(),
				onAction: review
			});
			return;
		}
		if (!accounts.length) {
			this.suggested = [];
			return;
		}
		if (!domain || more.length || accounts.length !== this.host.selectedAccounts.length) {
			showToast(m.compose_links_offer_review(), 'neutral', {
				...options,
				description: [...new Set(this.suggested.map(({ url }) => linkSite(url)))].join(', '),
				actionLabel: m.nav_review(),
				onAction: review
			});
			return;
		}
		const accountIds = accounts.map((account) => account.id);
		showToast(m.compose_links_offer({ domain }), 'neutral', {
			...options,
			description:
				accounts.length === 1
					? m.compose_links_offer_one({ site: linkSite(first.url) })
					: m.compose_links_offer_many({ site: linkSite(first.url), count: accounts.length }),
			actionLabel: m.compose_links_track(),
			onAction: () => {
				const current = this.suggested[0];
				this.suggested = [];
				if (!current) return;
				// The offer named these accounts; a changed selection needs a fresh look.
				const now = this.scopeAccounts(current.postKey, current.scope).map(({ id }) => id);
				if (now.join() !== accountIds.join()) {
					this.open(current.postKey, current.scope, [current.start]);
					return;
				}
				void this.track({
					postKey: current.postKey,
					scope: current.scope,
					ranges: [current],
					accountIds,
					domain
				}).then((saved) => {
					if (!saved && this.error) showToast(this.error, 'error');
				});
			}
		});
	}

	open = (postKey: string, scope: LinkScope, picked?: number[]) => {
		this.dismissSuggestion();
		this.error = '';
		// A single pasted URL was already pointed at; several still need a choice.
		if (picked?.length === 1) {
			const row = this.rows(postKey, scope).find(({ start }) => start === picked[0]);
			if (row) this.chooseRow([], row, postKey, scope, true);
		}
		this.dialog = { postKey, scope };
		void this.loadLibrary();
	};

	/** Returns true once the chosen links are saved and applied. */
	track = async (request: TrackRequest): Promise<boolean> => {
		if (this.busy || !this.host.editable) return false;
		const { postKey, scope, domain, shared = false } = request;
		const workspaceId = this.host.selectedWorkspaceId;
		const session = captureQueryMutationSession();
		const rows = this.rows(postKey, scope);
		const campaign = request.campaign?.trim() ?? '';
		const anchors: Anchor[] = [];
		const reused: { anchor: Anchor; accountIds: string[]; link: SavedLink }[] = [];
		const created: { anchor: Anchor; accountIds: string[]; input: TrackedLinkInput }[] = [];
		for (const range of request.ranges) {
			const row = rows.find((item) => item.start === range.start && item.url === range.url);
			if (!row || row.eligibility === 'managed' || row.eligibility === 'blocked') continue;
			const open = row.accounts
				.filter(({ account, link }) => !link && request.accountIds.includes(account.id))
				.map(({ account }) => account.id);
			if (!open.length) continue;
			const anchor: Anchor = {
				id: ++this.anchorId,
				url: row.url,
				start: row.start,
				end: row.end,
				postKey,
				scope
			};
			anchors.push(anchor);
			const destination = taggedDestination(row.url, request.utm);
			const input: TrackedLinkInput = { destination, domain, origin: 'post' };
			if (campaign) input.campaign = campaign;
			const plain = destination === row.url && !campaign;
			for (const accountIds of shared ? [open] : open.map((id) => [id])) {
				const link =
					plain && !shared
						? this.reusable(postKey, accountIds[0], row.url, domain, reused)
						: undefined;
				if (link) reused.push({ anchor, accountIds, link });
				else created.push({ anchor, accountIds, input });
			}
		}
		if (!anchors.length) return false;
		if (created.length > 100) {
			this.error = m.compose_links_too_many();
			return false;
		}

		this.busy = true;
		this.error = '';
		this.pending = anchors;
		try {
			const inputs = created.map(({ input }) => input);
			// The same request keeps its ID, so a retry after a lost reply cannot create twice.
			const signature = JSON.stringify([workspaceId, postKey, inputs]);
			const requestId = this.requestIds.get(signature) ?? crypto.randomUUID();
			this.requestIds.set(signature, requestId);
			const links = inputs.length ? await this.api.createLinks(workspaceId, inputs, requestId) : [];
			if (links.length !== inputs.length) throw new Error('Unexpected tracked link count');
			this.requestIds.delete(signature);
			if (workspaceId !== this.host.selectedWorkspaceId || !queryMutationSessionIsCurrent(session))
				return false;

			const results = [
				...reused.map(({ anchor, accountIds, link }) => ({
					anchor,
					accountIds,
					linkId: link.linkId,
					shortUrl: link.shortUrl,
					reusable: true
				})),
				...created.map(({ anchor, accountIds, input }, index) => ({
					anchor,
					accountIds,
					linkId: links[index].id,
					shortUrl: links[index].short_url,
					// Tags, campaigns and shared counts are choices, so those links are not reused.
					reusable: !shared && !input.campaign && input.destination === anchor.url
				}))
			];
			this.remember(
				results
					.filter(({ reusable }) => reusable)
					.flatMap(({ anchor, accountIds, linkId, shortUrl }) =>
						accountIds.map((accountId) => ({
							postKey,
							accountId,
							url: anchor.url,
							linkId,
							shortUrl
						}))
					)
			);
			return this.apply(postKey, scope, results);
		} catch (cause) {
			if (workspaceId === this.host.selectedWorkspaceId)
				this.error = toUserMessage(cause, m.compose_links_save_failed());
			return false;
		} finally {
			this.pending = [];
			this.busy = false;
		}
	};

	private apply(
		postKey: string,
		scope: LinkScope,
		results: {
			anchor: Anchor;
			accountIds: string[];
			linkId: string;
			shortUrl: string;
		}[]
	): boolean {
		const post = this.host.editable ? this.post(postKey) : undefined;
		const anchorBody = this.scopeBody(postKey, scope);
		const added: ComposerTrackedLink[] = [];
		if (post && anchorBody !== null) {
			for (const { anchor: requested, accountIds, linkId, shortUrl } of results) {
				// The text may have moved while the request ran; a lost URL stays untracked.
				const anchor = this.pending.find(({ id }) => id === requested.id);
				if (!anchor) continue;
				for (const accountId of accountIds) {
					const body = this.host.getVariantContent(accountId, postKey) ?? post.content;
					const range = remapLinkRange(anchorBody, body, anchor);
					if (!range) continue;
					added.push({
						account_id: accountId,
						link_id: linkId,
						url: range.url,
						short_url: shortUrl,
						start: range.start,
						end: range.end
					});
				}
			}
		}
		if (!added.length) {
			showToast(m.compose_links_text_changed(), 'info');
			return false;
		}
		const replaces = (link: ComposerTrackedLink) =>
			added.some((item) => item.account_id === link.account_id && item.start === link.start);
		this.host.posts = this.host.posts.map((item) =>
			item.key === postKey
				? {
						...item,
						trackedLinks: [...(item.trackedLinks ?? []).filter((link) => !replaces(link)), ...added]
					}
				: item
		);
		this.releaseChoices(postKey, scope, added);
		this.host.onTracked();
		showToast(m.compose_links_tracked(), 'success', {
			id: TRACKED_TOAST_ID,
			actionLabel: m.common_undo(),
			onAction: () => this.useOriginal(postKey, scope, added),
			duration: 10_000
		});
		return true;
	}

	/** Tracked or restored URLs start unselected if they are offered again. */
	private releaseChoices(postKey: string, scope: LinkScope, links: ComposerTrackedLink[]) {
		for (const row of this.rows(postKey, scope))
			if (
				row.accounts.some(({ link }) =>
					links.some(
						(item) => item.account_id === link?.account_id && item.link_id === link.link_id
					)
				)
			)
				this.chooseRow([], row, postKey, scope, false);
	}

	/** Publishes the original URL again. The short link stays in the library. */
	useOriginal = (postKey: string, scope: LinkScope, links: ComposerTrackedLink[]) => {
		const post = this.post(postKey);
		if (!post?.trackedLinks || !this.host.editable) return;
		const removes = (link: ComposerTrackedLink) =>
			links.some((item) => item.account_id === link.account_id && item.link_id === link.link_id);
		const rest = post.trackedLinks.filter((link) => !removes(link));
		if (rest.length === post.trackedLinks.length) return;
		this.releaseChoices(postKey, scope, links);
		dismissToast(TRACKED_TOAST_ID);
		this.host.posts = this.host.posts.map((item) =>
			item.key === postKey ? { ...item, trackedLinks: rest.length ? rest : undefined } : item
		);
		this.host.onTracked();
	};

	private remember(links: SavedLink[]) {
		const known = new Set(this.saved.map((link) => `${link.accountId}:${link.linkId}`));
		this.saved.push(...links.filter((link) => !known.has(`${link.accountId}:${link.linkId}`)));
	}

	/** A link this draft already created and no longer uses. */
	private reusable(
		postKey: string,
		accountId: string,
		url: string,
		domain: string,
		taken: { link: SavedLink }[]
	): SavedLink | undefined {
		const used = this.post(postKey)?.trackedLinks?.map((link) => link.link_id) ?? [];
		return this.saved.find(
			(link) =>
				link.postKey === postKey &&
				link.accountId === accountId &&
				link.url === url &&
				new URL(link.shortUrl).hostname === domain &&
				!used.includes(link.linkId) &&
				!taken.some((item) => item.link === link)
		);
	}
}
