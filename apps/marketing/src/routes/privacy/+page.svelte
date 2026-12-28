<script lang="ts">
	import { resolve } from '$app/paths';
	import {
		formatLegalDate,
		formatPolicyEffectiveDate,
		legalChangeHistory,
		legalPolicy,
		privacyInventory,
		type LegalPolicyKey
	} from '@openpost/legal-policy';

	const effectiveDate = formatPolicyEffectiveDate(legalPolicy.privacy);
	const inventoryReviewedOn = formatLegalDate(privacyInventory.reviewed_on);
	const storageTechnologies = [
		'cookie',
		'localStorage',
		'sessionStorage',
		'IndexedDB',
		'OPFS',
		'Cache Storage'
	] as const;

	function policyName(document: LegalPolicyKey) {
		if (document === 'terms') return 'Terms of Service';
		if (document === 'refunds') return 'Refund Policy';
		return 'Privacy Policy';
	}

	function policyPath(document: LegalPolicyKey) {
		if (document === 'terms') return '/terms' as const;
		if (document === 'refunds') return '/refunds' as const;
		return '/privacy' as const;
	}
</script>

<header class="border-b py-14 sm:py-20">
	<div class="reading-shell">
		<p class="section-label">Legal</p>
		<h1 class="mt-4 text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
			Privacy Policy
		</h1>
		<p class="mt-5 text-lg leading-8 text-muted-foreground">
			What the hosted OpenPost service processes, why it does so, and the choices available to you.
		</p>
		<p class="mt-4 text-sm font-medium">
			This policy is for people who use or evaluate the hosted OpenPost service.
		</p>
		<div class="mt-5 flex flex-wrap gap-x-5 gap-y-2 text-sm font-medium">
			<a
				href={resolve('security')}
				class="focus-ring inline-flex min-h-11 items-center rounded-md text-primary"
				>Security details</a
			>
			<a
				href={resolve('trust')}
				class="focus-ring inline-flex min-h-11 items-center rounded-md text-primary"
				>Hosted service trust register</a
			>
		</div>
	</div>
</header>

<section class="section-pad">
	<article class="reading-shell prose dark:prose-invert">
		<p><strong>Effective date:</strong> {effectiveDate}</p>

		<p>
			<strong>Policy version:</strong>
			{legalPolicy.privacy.version}
		</p>

		<aside class="not-prose my-10 rounded-xl border bg-muted/30 p-6 sm:p-8">
			<p class="text-sm font-semibold tracking-wide text-primary uppercase">
				Plain-language summary
			</p>

			<p class="mt-3 text-sm leading-6 text-muted-foreground">{privacyInventory.summary_notice}</p>

			<ul class="mt-5 space-y-3 text-sm leading-6">
				{#each privacyInventory.summary_points as point (point)}
					<li class="flex gap-3">
						<span class="text-primary" aria-hidden="true">•</span>
						<span>{point}</span>
					</li>
				{/each}
			</ul>
			<p class="mt-5 text-sm leading-6 text-muted-foreground">
				The <a
					class="focus-ring rounded-sm font-medium text-primary underline underline-offset-4"
					href={resolve('terms')}>Terms of Service</a
				>

				set the contract for the hosted service. The full sections below state the privacy rules.
			</p>
		</aside>

		<h2>1. Who is responsible</h2>
		<p>
			The hosted OpenPost service at <a href="https://app.openpo.st">app.openpo.st</a>
			is operated by Rodrigo Dias in Porto, Portugal. For privacy requests, email
			<a href="mailto:rodrigo@openpo.st">rodrigo@openpo.st</a>. OpenPost is the data controller for
			account and service data described in this policy.
		</p>
		<p>
			A self-hosted OpenPost installation is controlled by its operator. This policy does not govern
			an independent self-hosted installation; contact that operator about its practices.
		</p>

		<h2>2. Data we process</h2>
		<ul>
			<li>
				<strong>Account and workspace data:</strong> email address, display name, profile image, workspace
				and organization details, roles, invitations, and settings.
			</li>
			<li>
				<strong>Post data:</strong> drafts, scheduled and published content, media, account versions,
				OpenPost Image Editor designs and saved versions, explicitly cloud-saved OpenPost Video Editor
				projects, templates, brand settings, prompts, schedules, post status, and job history.
			</li>
			<li>
				<strong>Analytics data:</strong> account and content numbers for posts published through OpenPost,
				past results, update status, and safe platform error codes. This lets you inspect measured evidence
				and prepare a repurpose draft for review. Analytics records do not contain raw platform replies,
				remote media, access tokens, bot tokens, webhook secrets, or direct messages.
			</li>
			<li>
				<strong>Product and website telemetry:</strong> persistent first-party browser analytics after
				permission, or limited personless events after choosing cookie-free analytics; optional native
				app analytics after a separate per-server choice; opaque signed-in user and workspace identifiers;
				product and service events; country for persistent browser events; release, route-template, status,
				and sanitized error facts. We discard raw client IP after approved enrichment. We do not send
				post content, media, request bodies, credentials, email addresses, names, usernames, query strings,
				or raw URLs as telemetry properties.
			</li>
			<li>
				<strong>Brand font records:</strong> custom WOFF2, TTF, or OTF files, family and style details,
				and the account and time associated with the required font-license acknowledgement.
			</li>
			<li>
				<strong>Connected-account data:</strong> social network, account ID, username, profile, supported
				features, X plan when relevant, granted access, and encrypted access or refresh tokens. OpenPost
				does not ask for your social-network password.
			</li>
			<li>
				<strong>Security data:</strong> password hashes, session identifiers, passkey public-key material,
				TOTP settings, API token details, IP address, browser details, sign-in and token activity, and
				password-reset records. OpenPost never stores a readable account password.
			</li>
			<li>
				<strong>Billing data:</strong> plan access, subscription, checkout, customer, transaction, and
				billing-status identifiers received from Paddle or the payment provider identified at checkout.
				OpenPost does not receive or store full payment-card details.
			</li>
			<li>
				<strong>Support and service data:</strong> messages you send and replies you receive, your name
				and workspace name, feedback, service logs, errors, request timing, usage counters, and abuse-prevention
				signals.
			</li>
		</ul>

		<h2>3. How we receive data</h2>
		<p>
			We receive data from you when you register, set up a workspace, upload content, connect a
			social network, buy a plan, or contact support. We also receive account and post data from the
			networks you connect, billing status from Paddle or the payment provider identified at
			checkout, and limited technical data when your browser or client uses the service.
		</p>
		<p>
			Camera access is requested only after you choose a camera action. A live preview stays in the
			browser and is not saved. A still photo is uploaded to the selected workspace only after you
			choose to use it. OpenPost Video Editor can optionally record a camera track; that recording
			and its local project stay in browser storage until you choose a cloud save, Media save, or
			post handoff.
		</p>

		<h2>4. Why we use data</h2>
		<ul>
			<li>
				Provide, secure, and support accounts, workspaces, publishing, analytics, and automation.
			</li>

			<li>Send content to the social networks and accounts you select.</li>

			<li>
				Draft image alternative text, generate or check post content, and run workflow AI or
				structured decision steps when you use those optional features.
			</li>

			<li>Process subscriptions, enforce plan limits, and keep billing records.</li>

			<li>Detect abuse, investigate failures, and protect users and the service.</li>

			<li>Comply with law, enforce the Terms of Service, and resolve disputes.</li>

			<li>Improve the service using technical logs and error data.</li>

			<li>
				Understand acquisition, returning use, performance, and selected interactions through the
				browser analytics mode you choose.
			</li>
		</ul>
		<p>
			For users in the European Economic Area, these uses rely on performing our contract with you,
			our legitimate interests in operating and securing the service, compliance with legal
			obligations, or consent where consent is required. You can withdraw consent without affecting
			earlier lawful processing.
		</p>

		<h2>5. When data is shared</h2>
		<p>We share data only as needed with:</p>
		<ul>
			<li>
				<strong>Social networks you choose</strong>, such as X, Mastodon servers, Bluesky, LinkedIn,
				Meta services, TikTok, or YouTube, to connect accounts and perform requested publishing
				actions. Their terms and privacy policies then apply.
			</li>
			<li>
				<strong>Zernio</strong>, a company in Spain that signs you in and publishes for some
				networks: TikTok, Instagram, Facebook, Threads, WhatsApp Business, Google Business Profile,
				Pinterest, and Telegram. For accounts connected this way it receives the network sign-in and
				access token, the account profile, and the content, media, settings, and schedule of your
				posts, and, when you use those features, analytics, comments, reviews, and messages.
				Accounts you connect directly to a network do not go through Zernio.
			</li>
			<li>
				<strong>An identity provider you choose</strong>, such as Google, when you use that provider
				to sign in or link an identity.
			</li>
			<li>
				<strong>Hosting companies</strong> that run the app, database, media, email, network, analytics,
				and backups under their service terms.
			</li>
			<li>
				<strong>OpenAI</strong> receives requests through its global API. Processing may take place outside
				the EU, including in the United States. Writing and research tools send your prompt and relevant
				sources. Editor assistants can send project context, selected images and tool results. Find clips
				sends transcript words and timings. Workflow, inbox and publishing checks send the content to
				evaluate and the criteria for each decision.
			</li>
			<li>
				For alt text, OpenAI receives a 400-pixel JPEG thumbnail and up to 1,000 characters of
				related draft text. Image generation sends your prompt and settings. Edits can also include
				the source image and mask. Images submitted to fal before the switch remain subject to its
				default 90-day retention period.
			</li>
			<li>
				<a href="https://developers.openai.com/api/docs/guides/your-data">OpenAI’s API policy</a>
				allows it to keep prompts and responses in abuse monitoring logs for up to 30 days by default,
				or longer for legal or safety reasons. OpenAI does not train on API data by default. OpenPost
				records the account, feature, model, time, outcome and available usage figures so administrators
				can review estimated costs. The spend report excludes prompts and results.
			</li>
			<li>
				<strong>Paddle and prior payment providers</strong> for checkout, subscriptions, tax, billing
				records, refunds, fraud prevention, and customer portals. Paddle acts as Merchant of Record for
				orders it processes.
			</li>
			<li>
				<strong>Stock-media services you search</strong> to return requested photo or video results and
				record provider-required selection or download events.
			</li>
			<li>
				<strong>Discord</strong> hosts a private support channel so the founder can contact you in OpenPost.
				After you verify your new Cloud account and acknowledge this policy, OpenPost sends Discord your
				name, username, email address, signup time, conversation number and a link to your account in
				the owner console. Only the OpenPost owner can open that record. When you write, Discord receives
				your message, name, current workspace name if you have one, and any screenshot or diagnostics
				you choose to share. OpenPost saves the conversation, including the founder’s replies, so you
				can read it in the app. Older feedback forms may also send your email address when shown before
				submission.
			</li>
			<li>
				<strong>Authorities or other parties</strong> when reasonably necessary to comply with law, protect
				rights and safety, investigate abuse, or complete a business reorganization.
			</li>
		</ul>
		<p>
			OpenPost does not sell personal data, build advertising profiles, or share personal data for
			cross-context behavioral advertising.
		</p>
		<p>
			The dated
			<a href={resolve('trust')}>Hosted service trust register</a>

			names current data locations, service providers, user-directed recipients,
			international-transfer facts, and the human production-access boundary.
		</p>

		<h2 id="youtube-api-data" class="scroll-mt-24">6. Google and YouTube API data</h2>
		<p>
			If you connect YouTube, OpenPost uses Google API data only to provide the connection, video
			publishing, channel or video analytics, native-post imports, and comment features you request.
			That use and transfer comply with the
			<a href="https://developers.google.com/terms/api-services-user-data-policy"
				>Google API Services User Data Policy</a
			>, including its Limited Use requirements. OpenPost does not use Google user data for ads,
			credit decisions, or unrelated profiling.
		</p>
		<p>
			OpenPost uses YouTube API Services. Google's handling of information is described in the
			<a href="https://policies.google.com/privacy">Google Privacy Policy</a>.
		</p>
		<h3>Information accessed, collected, and stored</h3>
		<p>
			Depending on your permissions and the features you enable, OpenPost accesses and stores the
			following information through the YouTube Data API and YouTube Analytics API:
		</p>
		<ul>
			<li>
				Channel identity and profile information, including channel ID, channel name, custom URL or
				handle, profile image URL, and subscriber count. We use these to identify the channel you
				connect, display its profile, and show available account information.
			</li>
			<li>
				Video and playlist information, including video IDs and links, playlist IDs and names, the
				uploads-playlist ID, public video titles, descriptions, publication times, and privacy or
				processing status. We use these to offer playlist choices, import eligible public posts when
				enabled, and associate publishing results and comments with the correct video.
			</li>
			<li>
				Publication records, including the video ID and URL returned by YouTube, upload and
				processing state, and the title, description, video, thumbnail, captions, playlist choice,
				schedule, visibility, audience, and other publishing settings you submit. We store these to
				publish your content, resume interrupted uploads, and show delivery outcomes. The video,
				thumbnail, and caption files you supply are uploaded to YouTube for your selected action.
				Native-post imports retrieve metadata, not copies of videos from YouTube.
			</li>
			<li>
				Channel and video metrics, including subscriber and video counts, views, likes, and comment
				counts. Date-bound Analytics reports can include views, estimated watch time, average view
				duration and percentage viewed, subscribers gained and lost, likes, comments, and shares. We
				store normalized metric values, source, retrieval time, and reporting periods to display
				your account and post performance and produce requested reports or CSV exports.
			</li>
			<li>
				Comments and replies, including text, comment and parent IDs, associated video, author
				channel ID, display name and profile image URL, publication time, and moderation state. We
				store these for enabled inbox collection, to show conversations, and to send or moderate
				comments when you request those actions.
			</li>
			<li>
				Authorization information, including granted scopes, encrypted access and refresh tokens,
				token expiry, and connection status. We use these to maintain the connection and perform
				authorized actions. OpenPost does not receive or store your Google or YouTube password.
			</li>
		</ul>
		<p>
			This information is processed by the Hosted service and the infrastructure providers named in
			the

			<a href={resolve('trust')}>Hosted service trust register</a>. Authorized workspace members can
			access the connected channel's content and results according to their roles. Your requested
			uploads, replies, and moderation actions send the relevant content and identifiers to YouTube.
			Exported YouTube data remains subject to the
			<a href={resolve('terms') + '#youtube-data-exports'}>YouTube data export conditions</a>,
			including deletion or refresh within 30 calendar days of the last fetch or refresh from
			YouTube. Downloading a file does not restart that period.
		</p>
		<h3 id="youtube-data-deletion" class="scroll-mt-24">
			Storage, deletion, and access revocation
		</h3>
		<p>
			The retention schedule below describes the records OpenPost keeps and their deletion triggers.
			Access and refresh tokens are encrypted in the service database and retained for the
			authorized connection until revoked or removed. Disconnecting a single destination stops its
			use but can leave a shared authorization grant in place.
		</p>
		<p>
			You can disconnect a YouTube account or revoke its grant in OpenPost. You can also revoke
			OpenPost's access on the
			<a href="https://security.google.com/settings/security/permissions"
				>Google security settings page</a
			>. To request deletion of stored YouTube data without deleting your OpenPost account, or to
			ask a privacy question, contact <a href="mailto:rodrigo@openpo.st">rodrigo@openpo.st</a> and identify
			the connected channel and workspace. You can also request account deletion from account settings.
		</p>
		<p>
			YouTube analytics, imported metadata, and fetched comment caches expire after 22 days. Channel
			profiles are refreshed after 21 days, or their stale name and image are cleared. We delete
			data covered by a YouTube data-deletion request or a grant revocation made through OpenPost as
			soon as possible and within seven calendar days. Data obtained under consent revoked through
			Google security settings must be deleted as soon as possible and within 30 calendar days of
			revocation. Deleting data stored by OpenPost does not delete videos, comments, or other data
			stored by YouTube. Use YouTube's own controls to delete that content.
		</p>

		<h2>7. Retention and deletion</h2>
		<p>
			The schedule below states who operates each Hosted service data category, why it is kept, its
			current duration, and the event that deletes it or ends its use. “No general age-based purge”
			means the database does not currently delete that category merely because it reached a fixed
			age. Authorization can still expire before a row is physically removed.
		</p>
		<p>
			You can download an account export or request permanent deletion from account settings.
			Deletion can be delayed when you must first transfer shared ownership, cancel active billing,
			or preserve the last required instance administrator. Primary account and personal workspace
			data are removed when deletion completes. The Hosted service makes daily database and media
			recovery copies in restricted operator storage on a private NAS. At most seven successful
			database and media snapshots are retained. An independent hourly cleanup removes OpenPost
			snapshots older than six days, including when a new backup fails. Operator-created repair or
			incident snapshots follow a separate review and are kept only while needed for recovery,
			security, legal duties, fraud prevention, or enforcing legal rights. OpenPost does not add a
			separate application-level encryption layer to each backup artifact. Recovery copies
			containing YouTube API data, including exceptional snapshots, remain subject to the YouTube
			deletion and refresh deadlines above.
		</p>
		<p><strong>Retention schedule reviewed:</strong> {inventoryReviewedOn}</p>

		<div
			class="not-prose my-8 overflow-x-auto rounded-xl border"
			role="region"
			aria-label="Hosted service retention schedule"
		>
			<table class="min-w-[76rem] border-collapse text-left text-sm">
				<caption class="sr-only">
					Hosted service data retention schedule and deletion triggers
				</caption>
				<thead class="bg-muted/50">
					<tr>
						<th class="w-64 border-b p-4 font-semibold" scope="col">Category</th>
						<th class="w-72 border-b p-4 font-semibold" scope="col">Owner and purpose</th>
						<th class="w-80 border-b p-4 font-semibold" scope="col">Duration</th>
						<th class="w-96 border-b p-4 font-semibold" scope="col">Deletion trigger and limits</th>
					</tr>
				</thead>
				<tbody class="divide-y">
					{#each privacyInventory.managed_retention as entry (entry.id)}
						<tr class="align-top">
							<th class="p-4 font-semibold" scope="row">
								{entry.category}
								<span class="mt-2 block text-xs leading-5 font-normal text-muted-foreground"
									>{entry.includes}</span
								>
							</th>
							<td class="p-4 leading-6">
								<span class="font-medium">{entry.owner}</span>
								<span class="mt-2 block text-muted-foreground">{entry.purpose}</span>
							</td>
							<td class="p-4 leading-6 text-muted-foreground">
								{entry.duration}
							</td>
							<td class="p-4 leading-6">
								{entry.deletion_trigger}
								<span class="mt-2 block text-muted-foreground"
									><strong class="font-medium text-foreground">Limits:</strong>
									{entry.exceptions}</span
								>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>

		<h2>8. Cookies and browser storage</h2>
		<p>
			The inventory below covers first-party cookies, localStorage, sessionStorage, IndexedDB
			databases and object stores, Origin Private File System (OPFS) roots and patterns, and Cache
			Storage names used by the app, marketing site, and documentation site. An exact identifier is
			one fixed name. A prefix covers names with a generated suffix. The inventory was reviewed on {inventoryReviewedOn}.
		</p>
		<p>
			OpenPost Image Editor background removal runs in your browser with model and runtime files
			served by the OpenPost operator. Source pixels are not sent to a background-removal service. A
			result is uploaded to the selected workspace only when processing succeeds.
		</p>
		<p>
			The Hosted service, marketing site, and documentation site use PostHog EU Cloud for product,
			service, error, and website telemetry. Before you choose, OpenPost sends no optional browser
			telemetry. If you allow analytics cookies, first-party identity and sessions can continue
			across OpenPost sibling subdomains. PostHog derives country for those browser events before
			discarding the raw IP. If you choose cookie-free analytics under More options, OpenPost sends
			limited personless events with daily server-hashed identity and no geography. Decline turns
			optional browser analytics fully off. Do Not Track and Global Privacy Control force that full
			browser opt-out. The signed-in app and backend use opaque OpenPost identifiers for separately
			disclosed service telemetry; the browser choice does not disable authoritative backend
			outcomes. Autocapture, heatmaps, surveys, console capture, network timing and bodies,
			advertising profiles, and cross-site tracking are disabled. The privacy-enhanced YouTube
			player is loaded only when you open the product demo; YouTube may then process device and
			playback data.
		</p>
		<p>
			If you accept analytics cookies, OpenPost also records how you use the Hosted service's
			sign-up and checkout pages: what the page shows, where you move, click, and scroll. This helps
			us find out why people get stuck or leave. Before a recording leaves your browser, everything
			you type, email addresses, names, pictures, and any text that is not OpenPost's own are
			hidden. Paddle's payment form is never recorded. No other page is recorded. PostHog keeps
			recordings for 30 days. If you accepted before the cookie notice mentioned recordings, nothing
			is recorded unless you accept again. You can decline at any time under Cookie preferences on
			this site or Usage data sharing in the app's settings.
		</p>
		<p>
			The native app sends screen visits, selected actions, device and app version facts, and
			sanitized JavaScript errors only after you choose Allow analytics. Change this in Privacy. The
			preference is stored securely for each server on the device. Analytics identity and pending
			events stay in memory and are cleared when you decline, switch server, or change account.
			Consented signed-in activity uses the opaque OpenPost user ID. Native analytics does not
			include location, touch histories, recordings, post content, or native crash dumps.
		</p>

		<p>
			OpenPost Video Editor live previews, optional screen, camera, and audio recording, editing,
			transcription, voice detection, framing analysis, and export run in the browser. Model files
			are downloaded only after the user starts the related tool. Local project data, recordings,
			sources, and exports are uploaded only when the user chooses a cloud save, Media save, or post
			handoff.
		</p>

		{#each storageTechnologies as technology (technology)}
			{@const entries = privacyInventory.browser_storage.filter(
				(entry) => entry.technology === technology
			)}
			<h3>{technology}</h3>
			<div
				class="not-prose my-6 overflow-x-auto rounded-xl border"
				role="region"
				aria-label={`${technology} identifier inventory`}
			>
				<table class="min-w-[70rem] border-collapse text-left text-sm">
					<caption class="sr-only">{technology} identifier inventory</caption>
					<thead class="bg-muted/50">
						<tr>
							<th class="w-64 border-b p-4 font-semibold" scope="col">Identifier</th>
							<th class="w-80 border-b p-4 font-semibold" scope="col">Owner and purpose</th>
							<th class="w-96 border-b p-4 font-semibold" scope="col">Scope and duration</th>
							<th class="w-40 border-b p-4 font-semibold" scope="col">Necessity</th>
						</tr>
					</thead>
					<tbody class="divide-y">
						{#each entries as entry (entry.id)}
							<tr class="align-top">
								<th class="p-4 font-normal" scope="row">
									<code class="break-all">{entry.identifier}</code>
									<span class="mt-2 block text-xs tracking-wide text-muted-foreground uppercase"
										>{entry.identifier_kind}</span
									>
								</th>
								<td class="p-4 leading-6">
									<span class="font-medium">{entry.owner}</span>
									<span class="mt-2 block text-muted-foreground">{entry.purpose}</span>
								</td>
								<td class="p-4 leading-6">
									{entry.scope}
									<span class="mt-2 block text-muted-foreground"
										><strong class="font-medium text-foreground">Duration:</strong>
										{entry.duration}</span
									>
								</td>
								<td class="p-4 leading-6">
									{entry.necessity === 'strictly_necessary'
										? 'Strictly necessary'
										: entry.necessity === 'analytics'
											? 'Optional analytics'
											: 'Functional'}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/each}

		<h2>9. International transfers</h2>
		<p>
			Your selected social networks and some service providers may process data outside Portugal or
			the European Economic Area. When OpenPost controls a transfer and a safeguard is required, it
			must use an adequacy decision, contractual safeguards, or another lawful transfer method. The
			Hosted service trust register states the current provider-specific facts and any unresolved
			documentation gap. Publishing to a social network is also a transfer that you choose.
		</p>

		<h2>10. Your rights</h2>
		<p>
			Depending on where you live, you may have rights to access, correct, export, delete, restrict,
			or object to processing, and to withdraw consent. Use account settings for export and deletion
			or email <a href="mailto:rodrigo@openpo.st">rodrigo@openpo.st</a>. We may need to verify your
			identity before completing a request.
		</p>
		<p>
			You may also complain to your local data-protection authority. In Portugal, this is the
			<a href="https://www.cnpd.pt/">Comissão Nacional de Proteção de Dados (CNPD)</a>.
		</p>

		<h2>11. Security</h2>
		<p>
			OpenPost uses encrypted social account tokens, password hashing, secure session cookies,
			limited tool tokens that you can remove, access controls, TOTP, passkeys, request limits,
			backups, and checks for unsafe software packages. No internet service can guarantee full
			security. Report a suspected security flaw to
			<a href="mailto:openpost+security@rgo.pt">openpost+security@rgo.pt</a>.
		</p>

		<h2>12. Children</h2>
		<p>
			The hosted service is not directed to anyone under 18. Do not create an account if you are
			under 18.
		</p>

		<h2>13. Changes and contact</h2>
		<p>
			We may update this policy when the service or legal requirements change. Material changes will
			be announced in the service or by email when appropriate, and the policy version and effective
			date will change. Corrections to spelling, formatting, or links that do not change meaning
			keep the same version. Questions and requests can be sent to
			<a href="mailto:rodrigo@openpo.st">rodrigo@openpo.st</a>.
		</p>
		<p>
			{legalChangeHistory.scope} This history was reviewed on {formatLegalDate(
				legalChangeHistory.reviewed_on
			)}.
		</p>
		<div class="not-prose mt-8 divide-y border-y">
			{#each legalChangeHistory.entries as entry (`${entry.document}:${entry.version}`)}
				<section class="py-6">
					<h3 class="text-base font-semibold">
						<a
							class="focus-ring rounded-sm text-primary underline underline-offset-4"
							href={resolve(policyPath(entry.document))}>{policyName(entry.document)}</a
						>
						<span class="font-normal text-muted-foreground">version {entry.version}</span>
					</h3>
					<p class="mt-2 text-sm leading-6 text-muted-foreground">
						Effective {formatLegalDate(entry.effective_date)}
					</p>
					<ul class="mt-3 space-y-2 text-sm leading-6">
						{#each entry.changes as change (change)}
							<li class="flex gap-3">
								<span class="text-primary" aria-hidden="true">•</span>
								<span>{change}</span>
							</li>
						{/each}
					</ul>
				</section>
			{/each}
		</div>
	</article>
</section>
