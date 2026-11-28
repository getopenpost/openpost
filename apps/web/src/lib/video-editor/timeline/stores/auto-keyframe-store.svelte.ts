/**
 * Auto-key (record) mode. One switch for the whole editor: while it is on,
 * changing any animatable value writes a key at the playhead, as the
 * After Effects stopwatch or Resolve's auto-key do. The keyframe editor's
 * Record button and its shortcut drive it.
 */
let recording = $state(false);

export const autoKeyframeStore = {
	get recording(): boolean {
		return recording;
	},
	toggle(): boolean {
		recording = !recording;
		return recording;
	},
	reset(): void {
		recording = false;
	}
};
