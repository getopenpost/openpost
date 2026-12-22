<script lang="ts">
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Check from '@lucide/svelte/icons/check';
	import Copy from '@lucide/svelte/icons/copy';
	import Github from '@lucide/svelte/icons/github';
	import { Button } from '@openpost/ui/components/button';
	import { discordCommunityUrl, githubUrl, selfHostingDocsUrl } from '../../_marketing';
	import { live } from '../motion/live';

	// The docker run install from apps/docs/content/docs/self-hosting/index.mdx, wrapped narrower.
	// `touch` keeps a pasted command working without the guide's .env step: an empty file
	// leaves the local URL default, and OpenPost generates its secrets on first start.
	const installCommand = [
		'touch .env',
		'docker volume create openpost_data',
		'docker run -d --name openpost \\',
		'  --restart unless-stopped -p 8080:8080 \\',
		'  --mount source=openpost_data,target=/data \\',
		'  --env-file .env \\',
		'  ghcr.io/getopenpost/openpost:latest'
	].join('\n');

	let drawn = $state(false);
	let copied = $state(false);
	let copyTimer: ReturnType<typeof setTimeout> | undefined;

	async function copyInstall() {
		try {
			await navigator.clipboard.writeText(installCommand);
		} catch {
			return;
		}
		copied = true;
		clearTimeout(copyTimer);
		copyTimer = setTimeout(() => (copied = false), 2000);
	}
</script>

<section
	class="marketing-shell open-source"
	aria-labelledby="open-source-heading"
	use:live={(on) => (drawn ||= on)}
>
	<div class="panel dark">
		<div class="copy">
			<h2 id="open-source-heading">Open source.<br />Yours to run.</h2>
			<p>We host it for you, or you run the same OpenPost on your own server.</p>
			<div class="actions">
				<Button href={githubUrl} target="_blank" rel="noreferrer" size="lg" class="marketing-cta">
					<Github aria-hidden="true" /> Star on GitHub
				</Button>
				<a
					class="focus-ring marketing-link"
					href={discordCommunityUrl}
					target="_blank"
					rel="noreferrer">Join Discord <ArrowUpRight size={16} aria-hidden="true" /></a
				>
			</div>
			<div class="terminal">
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<pre class="focus-ring" aria-label="Install command" tabindex="0"><code
						>{installCommand}</code
					></pre>
				<button type="button" class="copy-command focus-ring" onclick={copyInstall}>
					{#if copied}<Check size={16} aria-hidden="true" /> Copied{:else}<Copy
							size={16}
							aria-hidden="true"
						/> Copy{/if}<span class="sr-only"> install command</span>
				</button>
				<span class="sr-only" aria-live="polite">{copied ? 'Copied' : ''}</span>
			</div>
			<a class="focus-ring marketing-link" href={selfHostingDocsUrl} data-sveltekit-reload>
				Read the self-hosting guide <ArrowUpRight size={16} aria-hidden="true" />
			</a>
		</div>
		<figure class:drawn>
			<img
				src="/assets/star-history/star-history-dark.svg"
				alt="OpenPost GitHub stars climbing since launch"
				width="800"
				height="533"
				loading="lazy"
			/>
		</figure>
	</div>
</section>

<style>
	.panel {
		position: relative;
		isolation: isolate;
		overflow: clip;
		border-radius: 1rem;
		background: #17120f;
		color: #fffaf0;
	}
	.copy {
		display: grid;
		justify-items: start;
		gap: 1.25rem;
		max-width: 33rem;
		padding: clamp(1.5rem, 4vw, 3.5rem);
	}
	h2 {
		font-size: clamp(2.25rem, 4.6vw, 4.25rem);
		font-weight: 600;
		line-height: 1;
		letter-spacing: -0.04em;
	}
	p {
		max-width: 34ch;
		font-size: 1.125rem;
		line-height: 1.5;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1.5rem;
	}
	.terminal {
		position: relative;
		width: 100%;
		min-width: 0;
		border-radius: 0.75rem;
		background: #2a221d;
	}
	pre {
		overflow-x: auto;
		padding: 1rem 1.125rem;
		border-radius: inherit;
		font-family: 'Geist Mono Variable', monospace;
		font-size: 0.8125rem;
		line-height: 1.7;
	}
	.copy-command {
		position: absolute;
		inset: 0.25rem 0.25rem auto auto;
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		min-height: 2.75rem;
		padding-inline: 0.75rem;
		border-radius: 0.5rem;
		background: #2a221d;
		font-size: 0.875rem;
		font-weight: 550;
		cursor: pointer;
	}
	.copy-command:hover {
		background: #3a3029;
	}
	figure {
		padding: 0 1rem 1.25rem;
	}
	figure img {
		width: 100%;
		height: auto;
	}
	@media (min-width: 900px) {
		figure {
			position: absolute;
			z-index: -1;
			inset: auto 0 1.25rem auto;
			width: 58%;
			padding: 0 1rem 0 0;
		}
		.panel {
			min-height: 40rem;
			display: grid;
			align-items: center;
		}
	}
	@media (prefers-reduced-motion: no-preference) {
		/* The curve prints left to right, one pattern tile at a time. */
		figure img {
			clip-path: inset(0 100% 0 0);
		}
		figure.drawn img {
			clip-path: inset(0);
			transition: clip-path 1.8s steps(72);
		}
	}
	@media (scripting: none) {
		figure img {
			clip-path: none;
		}
	}
</style>
