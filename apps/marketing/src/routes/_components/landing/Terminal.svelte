<script lang="ts">
	import { live } from '../motion/live';

	// The command, the prompt and the table match apps/cli (`post create`, confirmNaturalSchedule and
	// printPublicationSummary). The table is cut to the rows that matter here.
	const command = [
		'openpost post create \\',
		'  --content "v2 is live." \\',
		'  --accounts x,linkedin \\',
		'  --schedule "tomorrow 9am"'
	].join('\n');
	const answer = 'Schedule for Jan 08 2027 09:00 WET? [Y/n] y';
	const result = ['FIELD          VALUE', 'status         scheduled', 'variant_count  2'].join(
		'\n'
	);
	/** Letters of quiet before the answer, and again before the table. */
	const PAUSE = 14;
	let typed = $state(command.length + PAUSE * 2);
	let timer: ReturnType<typeof setInterval> | undefined;
	let played = false;

	/** Types once, the first time it is seen. A terminal that keeps retyping is noise. */
	function type(visible: boolean) {
		if (!visible || played) return;
		played = true;
		typed = 0;
		timer = setInterval(() => {
			typed += 1;
			if (typed >= command.length + PAUSE * 2) clearInterval(timer);
		}, 24);
	}
	$effect(() => () => clearInterval(timer));
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="terminal focus-ring" tabindex="0" role="region" aria-label="Terminal" use:live={type}>
	<p class="sr-only">{command} {answer} {result}</p>
	<pre aria-hidden="true"><span class="prompt">$ </span>{command.slice(0, typed)}<span class="rest"
			>{command.slice(typed)}</span
		></pre>
	<pre aria-hidden="true" class="answer" class:rest={typed < command.length + PAUSE}>{answer}</pre>
	<pre
		aria-hidden="true"
		class="answer"
		class:rest={typed < command.length + PAUSE * 2}>{result}</pre>
</div>

<style>
	.terminal {
		height: 100%;
		overflow-x: auto;
		padding: 1.5rem;
		background: #1a1613;
		color: #f5eee6;
		font-size: clamp(0.875rem, 1.15vw, 1.0625rem);
		line-height: 1.75;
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
		white-space: pre-wrap;
		color: #b9aca0;
	}
	/* What is still to be typed is already there, faintly, so the window is never empty. */
	.rest {
		opacity: 0.3;
	}
</style>
