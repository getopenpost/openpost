/**
 * A typed time for "go to": `45` or `12.5` seconds, `1:30` minutes and
 * seconds, `00:01:02:15` or `1:02:15` timecode (frames last), and `+2s`,
 * `-10`, `+15f` relative to the playhead. Returns the frame, or null.
 */
export function parseTimecodeInput(input: string, fps: number, current: number): number | null {
	const text = input.trim().toLowerCase().replace(/\s+/gu, '');
	if (!text) return null;
	const rate = Math.max(1, Math.round(fps));
	const sign = text.startsWith('+') ? 1 : text.startsWith('-') ? -1 : 0;
	const body = sign === 0 ? text : text.slice(1);

	let frames: number | null = null;
	const unit = /^(\d+(?:\.\d+)?)(s|f)$/u.exec(body);
	if (unit) {
		const value = Number(unit[1]);
		frames = unit[2] === 'f' ? Math.round(value) : Math.round(value * fps);
	} else if (/^\d+(?:\.\d+)?$/u.test(body)) {
		frames = Math.round(Number(body) * fps);
	} else if (/^\d+(?::\d+){1,3}$/u.test(body)) {
		const parts = body.split(':').map(Number);
		if (parts.length === 2) {
			const [minutes, seconds] = parts as [number, number];
			frames = Math.round((minutes * 60 + seconds) * fps);
		} else {
			const [hours, minutes, seconds, frame] = (parts.length === 3 ? [0, ...parts] : parts) as [
				number,
				number,
				number,
				number
			];
			if (frame >= rate) return null;
			frames = Math.round((hours * 3600 + minutes * 60 + seconds) * fps) + frame;
		}
	}
	if (frames === null || !Number.isFinite(frames)) return null;
	return Math.max(0, sign === 0 ? frames : current + sign * frames);
}
