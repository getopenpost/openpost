<script lang="ts">
	import Tile from './Tile.svelte';

	// The command and prompt match apps/cli (`post create`, confirmNaturalSchedule).
	const lines = [
		{ kind: 'type', text: 'openpost post create \\' },
		{ kind: 'type', text: '  --content "v2 is live." \\' },
		{ kind: 'type', text: '  --accounts x,linkedin \\' },
		{ kind: 'type', text: '  --schedule "tomorrow 9am"' },
		{ kind: 'print', text: 'Schedule for Jan 08 2027 09:00 WET? [Y/n] y' }
	] as const;
	const total = lines.reduce((sum, line) => sum + line.text.length, 0);
	const starts = lines.map((_, index) =>
		lines.slice(0, index).reduce((sum, line) => sum + line.text.length, 0)
	);
	let shown = $state(total);
	let timer: ReturnType<typeof setInterval> | undefined;
	let played = false;

	/** Types once. A terminal that keeps retyping is noise. */
	function onlive(live: boolean) {
		if (!live || played) return;
		played = true;
		shown = 0;
		timer = setInterval(() => {
			const last = shown >= starts[4];
			shown = Math.min(total, shown + (last ? 44 : 1));
			if (shown >= total) clearInterval(timer);
		}, 26);
	}
</script>

<Tile
	id="tile-terminal"
	title="Or hand it to your agent."
	text="MCP server, CLI, API, and n8n."
	href="https://openpo.st/docs/automate"
	link="Connect your tools"
	tone="orange"
	{onlive}
>
	<div class="terminal">
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<pre tabindex="0" aria-label="Example command"><code
				>{#each lines as line, index (line.text)}{@const cut = Math.max(
					0,
					Math.min(line.text.length, shown - starts[index])
				)}<span class={line.kind}
					>{line.text.slice(0, cut)}<span class="todo">{line.text.slice(cut)}</span></span
				>
{/each}</code
			></pre>
	</div>
</Tile>

<style>
	.terminal {
		position: absolute;
		inset: auto 0 0 clamp(1.25rem, 2.4vw, 2rem);
		border-radius: 0.875rem 0 0;
		background: #17120f;
		color: #ffe9cf;
	}
	pre {
		overflow-x: auto;
		padding: 1.5rem 1.25rem 2.25rem;
		border-radius: inherit;
		font-family: 'Geist Mono Variable', monospace;
		font-size: 0.9375rem;
		line-height: 1.75;
		scrollbar-width: none;
	}
	pre:focus-visible {
		outline: 2px solid #ffe9cf;
		outline-offset: -4px;
	}
	.print {
		color: #9fe3b6;
	}
	.todo {
		visibility: hidden;
	}
</style>
