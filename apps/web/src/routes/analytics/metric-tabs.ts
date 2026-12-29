export function ownsNavigationKey(event: KeyboardEvent) {
	return (
		!event.defaultPrevented &&
		!event.isComposing &&
		!event.altKey &&
		!event.metaKey &&
		!event.ctrlKey
	);
}

/** Both chart selectors use the same roving focus, skipping unavailable measures. */
export function navigateMetricTabs(event: KeyboardEvent & { currentTarget: HTMLElement }) {
	if (!ownsNavigationKey(event) || event.shiftKey) return;
	const tab = event.currentTarget;
	const list = tab.closest('[role="tablist"]');
	if (!list) return;
	const tabs = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]:enabled'));
	const at = tabs.findIndex((candidate) => candidate === tab);
	const rtl = getComputedStyle(tab).direction === 'rtl';
	const step =
		event.key === 'ArrowDown' || event.key === (rtl ? 'ArrowLeft' : 'ArrowRight')
			? 1
			: event.key === 'ArrowUp' || event.key === (rtl ? 'ArrowRight' : 'ArrowLeft')
				? -1
				: 0;
	const next =
		event.key === 'Home'
			? tabs[0]
			: event.key === 'End'
				? tabs.at(-1)
				: step
					? tabs[(at + step + tabs.length) % tabs.length]
					: undefined;
	if (!next) return;
	event.preventDefault();
	next.focus({ preventScroll: true });
	next.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
	next.click();
}
