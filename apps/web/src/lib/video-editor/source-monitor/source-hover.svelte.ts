/*
 * Which monitor owns playback and mark keys. The source monitor owns them
 * while it is hovered or focused, and stays the active monitor after a click
 * inside it until the pointer goes down elsewhere (the active-monitor rule of
 * Premiere and Resolve), so I and O mark the source the user is working in.
 */
let hovered = false;
let focused = false;
let active = false;

export const sourceHoverStore = {
	get isHovered(): boolean {
		return hovered;
	},
	get isFocused(): boolean {
		return focused;
	},
	get isActive(): boolean {
		return hovered || focused || active;
	},
	setHovered(value: boolean): void {
		hovered = value;
	},
	setFocused(value: boolean): void {
		focused = value;
	},
	/** The source monitor was the last monitor the pointer went down in. */
	setActive(value: boolean): void {
		active = value;
	}
};
