/**
 * Whether the Edit timeline shows the keyframe sheet. Module state, so the
 * toolbar button, the shortcut and the inspector agree and the sheet stays
 * open across sequence switches.
 */
let open = $state(false);

export const keyframeSheet = {
	get open(): boolean {
		return open;
	},
	setOpen(next: boolean): void {
		open = next;
	},
	toggle(): boolean {
		open = !open;
		return open;
	}
};
