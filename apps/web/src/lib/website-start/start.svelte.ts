import { isAbortError, toUserMessage } from '#lib/errors.ts';
import { getCurrentLocale } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';
import {
	readSessionStorage,
	removeSessionStorage,
	writeSessionStorage
} from '#lib/safe-storage.ts';
import { shownAddress, websiteHost } from './address.ts';
import {
	readWebsite,
	type WebsiteColor,
	type WebsiteEvent,
	type WebsiteFailure,
	type WebsiteLogo,
	type WebsitePage,
	type WebsitePost,
	type WebsiteVoice
} from './stream.ts';

export interface StartColor {
	id: string;
	name: string;
	value: string;
	role: WebsiteColor['role'];
}

export interface StartPost {
	/** Also the idempotency key of its draft, so a repeated save cannot make a second one. */
	id: string;
	purpose: WebsitePost['purpose'];
	text: string;
	source: string;
	/** The page the source is on, the way people read an address. */
	from: string;
	/** The site's own sentence, unchanged. */
	verbatim: boolean;
	removed: boolean;
}

export type StartPart = 'page' | 'logo' | 'colors' | 'fonts' | 'pages' | 'voice' | 'posts';

interface Findings {
	address: string;
	page: WebsitePage | null;
	logo: WebsiteLogo | null;
	colors: StartColor[];
	fonts: string[];
	voice: string;
	examples: string[];
	posts: StartPost[];
	arrived: StartPart[];
	complete: boolean;
}

const PARTS = 7;
const keyFor = (workspaceId: string) => `openpost-website-start:${workspaceId}`;

function empty(address = ''): Findings {
	return {
		address,
		page: null,
		logo: null,
		colors: [],
		fonts: [],
		voice: '',
		examples: [],
		posts: [],
		arrived: [],
		complete: false
	};
}

function colorName(color: WebsiteColor, accents: number): string {
	if (color.name) return color.name;
	switch (color.role) {
		case 'main':
			return m.website_start_color_main();
		case 'background':
			return m.common_background();
		case 'text':
			return m.video_editor_tool_text();
		default:
			return accents > 1
				? `${m.website_start_color_accent()} ${accents}`
				: m.website_start_color_accent();
	}
}

/** Says only what was counted, for sites whose voice was not described in words. */
function measuredVoice(voice: WebsiteVoice): string {
	const said: string[] = [];
	if (voice.sentences === 'short') said.push(m.website_start_voice_short());
	if (voice.sentences === 'long') said.push(m.website_start_voice_long());
	if (voice.person === 'we') said.push(m.website_start_voice_we());
	if (voice.person === 'i') said.push(m.website_start_voice_i());
	if (voice.exclamation) said.push(m.website_start_voice_exclamation());
	said.push(voice.emoji ? m.website_start_voice_emoji() : m.website_start_voice_no_emoji());
	return said.join(' ');
}

function failureMessage(code: WebsiteFailure, host: string): string {
	switch (code) {
		case 'invalid_url':
			return m.website_start_fail_invalid_url();
		case 'not_public':
			return m.website_start_fail_not_public();
		case 'blocked':
			return m.website_start_fail_blocked({ host });
		case 'not_found':
			return m.website_start_fail_not_found();
		case 'login':
			return m.website_start_fail_login();
		case 'profile':
			return m.website_start_fail_profile({ host });
		case 'too_large':
			return m.website_start_fail_too_large();
		case 'not_a_page':
			return m.website_start_fail_not_a_page();
		case 'timeout':
			return m.website_start_fail_timeout({ host });
		case 'unavailable':
			return m.website_start_fail_unavailable({ host });
	}
}

/**
 * One reading of a website, and the person's changes to it. It stays in this tab until it is
 * saved, so leaving halfway or reloading keeps what was found. Nothing here writes to the server.
 */
export class WebsiteStart {
	phase = $state<'ask' | 'reading' | 'ready' | 'failed'>('ask');
	/** One line on why the site could not be read. */
	failure = $state('');
	/** The voice was described in words, so the posts are written rather than chosen. */
	written = $state(false);
	/** Findings that came back from this tab are shown as they are, without arriving again. */
	restored = $state(false);
	found = $state<Findings>(empty());
	host = $derived(this.found.page?.host || websiteHost(this.found.address));
	#workspaceId: string;
	#reading: AbortController | null = null;

	constructor(workspaceId: string) {
		this.#workspaceId = workspaceId;
	}

	has(part: StartPart): boolean {
		return this.found.arrived.includes(part);
	}

	/** Continues an earlier reading of the same address. Any address matches when none is given. */
	restore(address: string): boolean {
		const stored = readSessionStorage(keyFor(this.#workspaceId));
		if (!stored) return false;
		try {
			// SAFETY: only `keep` below writes this key.
			const kept = JSON.parse(stored) as Findings;
			if (!kept.page || (address && kept.address !== address)) return false;
			this.found = kept;
			this.restored = true;
			this.phase = 'ready';
			return true;
		} catch {
			removeSessionStorage(keyFor(this.#workspaceId));
			return false;
		}
	}

	keep(): void {
		if (!this.found.page || this.phase === 'ask') return;
		writeSessionStorage(keyFor(this.#workspaceId), JSON.stringify($state.snapshot(this.found)));
	}

	forget(): void {
		this.cancel();
		removeSessionStorage(keyFor(this.#workspaceId));
	}

	ask(): void {
		this.forget();
		this.failure = '';
		this.phase = 'ask';
	}

	async read(address: string): Promise<void> {
		this.cancel();
		const reading = new AbortController();
		this.#reading = reading;
		this.found = empty(address);
		this.written = false;
		this.restored = false;
		this.phase = 'reading';
		try {
			await readWebsite(
				this.#workspaceId,
				address,
				(event) => {
					if (this.#reading === reading) this.#receive(event);
				},
				reading.signal
			);
		} catch (cause) {
			if (this.#reading !== reading || isAbortError(cause)) return;
			this.#end(toUserMessage(cause, m.website_start_fail_unavailable({ host: this.host })));
		}
	}

	/** Stops here and keeps what was found. */
	stop(): void {
		this.cancel();
		this.phase = this.found.page ? 'ready' : 'ask';
	}

	cancel(): void {
		this.#reading?.abort();
		this.#reading = null;
	}

	#end(failure = ''): void {
		this.#reading = null;
		// A page that answered is worth keeping even when a later part failed.
		if (failure && !this.found.page) {
			this.failure = failure;
			this.phase = 'failed';
			return;
		}
		this.found.complete = this.found.arrived.length === PARTS;
		this.phase = 'ready';
	}

	#receive(event: WebsiteEvent): void {
		const { found } = this;
		switch (event.type) {
			case 'page':
				found.page = event.page ?? null;
				break;
			case 'logo':
				found.logo = event.logo ?? null;
				break;
			case 'colors': {
				let accents = 0;
				found.colors = (event.colors ?? []).map((color) => {
					if (color.role === 'accent' && !color.name) accents += 1;
					return {
						id: crypto.randomUUID(),
						name: colorName(color, accents),
						value: color.value,
						role: color.role
					};
				});
				break;
			}
			case 'fonts':
				found.fonts = event.fonts ?? [];
				break;
			case 'pages':
				break;
			case 'voice':
				this.written = Boolean(event.voice?.summary);
				found.voice = event.voice ? event.voice.summary || measuredVoice(event.voice) : '';
				found.examples = event.voice?.examples ?? [];
				break;
			case 'posts':
				found.posts = (event.posts ?? []).map((post) => {
					const text = this.#postText(post);
					return {
						id: crypto.randomUUID(),
						purpose: post.purpose,
						text,
						source: post.source,
						from: shownAddress(post.source_url),
						verbatim: Boolean(post.starter) && text === post.text,
						removed: false
					};
				});
				break;
			case 'done':
				this.#end();
				return;
			case 'error':
				this.#end(failureMessage(event.code ?? 'unavailable', this.host));
				return;
			default:
				return;
		}
		found.arrived.push(event.type);
	}

	/** A question starter needs a question. One in another language than the site's would jar. */
	#postText(post: WebsitePost): string {
		const siteLanguage = this.found.page?.language?.split('-')[0]?.toLowerCase();
		const sameLanguage = !siteLanguage || siteLanguage === getCurrentLocale().split('-')[0];
		if (!post.starter || post.purpose !== 'question' || !sameLanguage || /\?\s*$/.test(post.text))
			return post.text;
		return `${post.text}\n\n${m.website_start_question_ending()}`;
	}
}
