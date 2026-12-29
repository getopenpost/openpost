import type { components, paths } from '@openpost/api-contract';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

/** What a call answers with. Null stands for "done, nothing to say", where the contract has that. */
type JsonBody<Operation> = Operation extends { responses: infer Responses }
	?
			| {
					[Status in keyof Responses & (200 | 201 | 202)]: Responses[Status] extends {
						content: { 'application/json': infer Body };
					}
						? Body
						: never;
			  }[keyof Responses & (200 | 201 | 202)]
			| (204 extends keyof Responses ? null : never)
	: never;

export interface SampleRequest {
	/** The values in place of `{id}` and the like. */
	params: Record<string, string>;
	query: URLSearchParams;
	signal: AbortSignal;
	json: <Body extends components['schemas'][keyof components['schemas']]>() => Promise<Body>;
}

type Answer<Operation> =
	| JsonBody<Operation>
	| ((request: SampleRequest) => JsonBody<Operation> | Promise<JsonBody<Operation>>);

/** Answers for the app's own API addresses. The contract checks every one of them. */
export type Samples = {
	[Path in keyof paths]?: { [Verb in Method & keyof paths[Path]]?: Answer<paths[Path][Verb]> };
} & {
	/** The app reads this address too, although the contract does not list it. */
	'/media/metadata'?: {
		get?: (request: SampleRequest) => { media: components['schemas']['MediaListItem'][] };
	};
};

interface Route {
	pattern: RegExp;
	names: string[];
	answers: Map<string, (request: SampleRequest) => Promise<Response>>;
}

/** `Samples` has checked the answer against the contract, so this only sends it. */
const responder =
	<Sample>(sample: Sample) =>
	async (request: SampleRequest): Promise<Response> => {
		const body = sample instanceof Function ? await sample(request) : sample;
		return body === null ? new Response(null, { status: 204 }) : Response.json(body);
	};

function compile(samples: Samples[]): Route[] {
	return samples
		.flatMap((group) => Object.entries(group))
		.map(([path, answers]) => {
			const names: string[] = [];
			const source = path.replace(/\{(\w+)\}/g, (_, name: string) => {
				names.push(name);
				return '([^/]+)';
			});
			return {
				pattern: new RegExp(`^${source}$`),
				names,
				answers: new Map(
					Object.entries(answers).map(([method, sample]) => [method, responder(sample)])
				)
			};
		})
		.sort((a, b) => a.names.length - b.names.length);
}

/** The app shows this sentence after its own, such as "Could not start connecting this account." */
const refusal = () =>
	new Response(
		JSON.stringify({
			status: 409,
			title: 'Sample page',
			detail: 'This is a sample page, so it stops here.'
		}),
		{ status: 409, headers: { 'content-type': 'application/problem+json' } }
	);

/**
 * Answers the app's requests in this window from sample data. Nothing leaves the browser, and
 * a request that has no sample answer is refused.
 */
export function installSampleApi(samples: Samples[]): void {
	const routes = compile(samples);
	const network = window.fetch.bind(window);

	window.fetch = async (input, init) => {
		const url = new URL(input instanceof Request ? input.url : input, location.href);
		if (url.origin !== location.origin || !url.pathname.startsWith('/api/v1/'))
			return network(input, init);

		const request = new Request(input, init);
		const { signal } = request;
		signal.throwIfAborted();
		const path = url.pathname.slice('/api/v1'.length);
		for (const { pattern, names, answers } of routes) {
			const match = pattern.exec(path);
			const answer = answers.get(request.method.toLowerCase());
			if (!match || !answer) continue;
			try {
				const params = Object.fromEntries(
					names.map((name, index) => [name, decodeURIComponent(match[index + 1])])
				);
				const response = await answer({
					params,
					query: url.searchParams,
					signal,
					json: () => request.json()
				});
				signal.throwIfAborted();
				return response;
			} catch (error) {
				signal.throwIfAborted();
				// A stale link or invalid request gets the same response as a missing sample.
				if (import.meta.env.DEV) console.warn('Could not answer sample request', error);
				return refusal();
			}
		}
		if (import.meta.env.DEV) console.warn(`No sample for ${request.method} ${path}${url.search}`);
		return refusal();
	};
}
