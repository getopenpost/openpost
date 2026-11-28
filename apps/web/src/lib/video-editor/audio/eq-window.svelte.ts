/** The one floating EQ window: which EQ it edits, or null when closed. */
import { eqTargetsEqual, type EqTarget } from './eq-target';

let target = $state.raw<EqTarget | null>(null);
let returnFocus: HTMLElement | null = null;

export const eqWindow = {
	get target(): EqTarget | null {
		return target;
	},
	open(next: EqTarget): void {
		returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		target = next;
	},
	toggle(next: EqTarget): void {
		if (eqTargetsEqual(target, next)) this.close();
		else this.open(next);
	},
	close(): void {
		target = null;
		returnFocus?.focus();
		returnFocus = null;
	}
};
