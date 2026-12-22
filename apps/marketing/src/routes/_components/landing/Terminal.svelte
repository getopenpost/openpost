<script lang="ts">
	import { live } from '../motion/live';

	// The command and prompt match apps/cli (`post create`, confirmNaturalSchedule).
	const command = [
		'openpost post create \\',
		'  --content "v2 is live." \\',
		'  --accounts x,linkedin \\',
		'  --schedule "tomorrow 9am"'
	].join('\n');
	const answer = 'Schedule for Jan 08 2027 09:00 WET? [Y/n] y';
	let typed = $state(command.length);
	let timer: ReturnType<typeof setInterval> | undefined;
	let played = false;

	/** Types once, the first time it is seen. A terminal that keeps retyping is noise. */
	function type(visible: boolean) {
		if (!visible || played) return;
		played = true;
		typed = 0;
		timer = setInterval(() => {
			typed += 1;
			if (typed >= command.length + 12) clearInterval(timer);
		}, 24);
	}
	$effect(() => () => clearInterval(timer));
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="terminal focus-ring" tabindex="0" role="region" aria-label="Terminal" use:live={type}>
	<p class="sr-only">{command} {answer}</p>
	<pre aria-hidden="true"><span class="prompt">$ </span>{command.slice(0, typed)}<span class="rest"
			>{command.slice(typed)}</span
		></pre>
	<pre
		aria-hidden="true"
		class="answer"
		class:rest={typed < command.length || typed < 12}>{answer}</pre>
</div>

<style>
	.terminal {
		height: 100%;
		overflow-x: auto;
		padding: 1.5rem;
		background: #1a1613;
		color: #f5eee6;
		font-size: clamp(0.9375rem, 1.25vw, 1.125rem);
		line-height: 1.8;
	}
	.focus-ring:focus-visible {
		box-shadow: inset 0 0 0 2px var(--ring);
	}
	pre {
		font-family: var(--theme-font-mono);
	}
	.prompt {
		color: #ff9a4d;
	}
	.answer {
		margin-top: 0.75rem;
		color: #b9aca0;
	}
	.rest {
		visibility: hidden;
	}
</style>
