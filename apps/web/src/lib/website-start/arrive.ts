import { EASE_OUT, reducedMotion } from '@openpost/ui/motion';
import { cubicIn, cubicOut } from 'svelte/easing';
import type { Attachment } from 'svelte/attachments';
import type { TransitionConfig } from 'svelte/transition';

/** A finding drops into the place that was kept for it. */
export function arrive({ index = 0, still = false }: { index?: number; still?: boolean } = {}) {
	return ((element: HTMLElement) => {
		if (still || reducedMotion()) return;
		const arriving = element.animate(
			[
				{ opacity: 0, transform: 'translateY(-8px) scale(0.94)' },
				{ opacity: 1, transform: 'none' }
			],
			{ duration: 260, delay: index * 70, easing: EASE_OUT, fill: 'backwards' }
		);
		return () => arriving.cancel();
	}) satisfies Attachment<HTMLElement>;
}

/**
 * Turns one face of a card over. The blank face goes first and the written one follows, so the
 * card ends flat with no transform left on its text.
 */
export function turn(
	_node: Element,
	{ index = 0, face, still = false }: { index?: number; face: 'blank' | 'written'; still?: boolean }
): TransitionConfig {
	if (still || reducedMotion()) return { duration: 0 };
	const written = face === 'written';
	return {
		delay: index * 120 + (written ? 120 : 0),
		duration: written ? 240 : 120,
		easing: written ? cubicOut : cubicIn,
		css: (_t, away) =>
			`transform: perspective(900px) rotateX(${(written ? 1 : -1) * away * 90}deg); opacity: ${away > 0.98 ? 0 : 1};`
	};
}
