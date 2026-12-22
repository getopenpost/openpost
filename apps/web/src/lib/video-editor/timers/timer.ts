export const TIMER_STYLES = ['numbers', 'ring', 'bar', 'disc', 'bomb', 'tomato'] as const;
export type TimerStyle = (typeof TIMER_STYLES)[number];
export type TextRasterContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface TimerSettings {
	style: TimerStyle;
	direction: 'down' | 'up';
	format: 'clock' | 'seconds' | 'percent';
	finishText?: string;
	warningSound?: boolean;
	/** Pitch of the warning beeps in Hz. The style decides when absent, like the next two. */
	toneFrequency?: number;
	/** Length of one beep in seconds. */
	toneSeconds?: number;
	/** Peak level of one beep, 0 to 1. */
	toneVolume?: number;
	finishHoldSeconds?: number;
	progressColor?: string;
	trackColor?: string;
	trackOpacity?: number;
	thickness?: number;
	startAngle?: number;
	segments?: number;
	rounded?: boolean;
	showValue?: boolean;
	bodyColor?: string;
	accentColor?: string;
	finishEffect?: boolean;
}

/** Colors the disc uses until the item or its settings name others. */
export const DISC_COLORS = {
	ring: '#4699f0',
	body: '#fdfdfd',
	knob: '#c4c4c4',
	digits: '#4b4c4e'
} as const;

/** The authored text style a new timer of this style starts with, for a box of `size` pixels. */
export function timerTextStyle(style: TimerStyle, size: number) {
	return style === 'disc'
		? {
				fontFamily: 'Orbitron Variable',
				fontSize: size * 0.4,
				fontWeight: 700,
				fontStyle: 'italic' as const,
				color: DISC_COLORS.digits
			}
		: {
				fontFamily: 'sans-serif',
				fontSize: size * (72 / 420),
				fontWeight: 700,
				fontStyle: 'normal' as const,
				color: '#ffffff'
			};
}

export function timerTiming(settings: TimerSettings, duration: number, fps: number) {
	const holdFrames = Math.min(
		Math.max(0, duration - 1),
		Math.max(0, Math.round((settings.finishHoldSeconds ?? 0) * fps))
	);
	return { holdFrames, activeFrames: duration - holdFrames };
}

export function timerValue(
	settings: TimerSettings,
	localFrame: number,
	duration: number,
	fps: number
) {
	const { holdFrames } = timerTiming(settings, duration, fps);
	const lastFrame = Math.max(1, duration - Math.max(1, holdFrames));
	const frame = Math.max(0, Math.min(localFrame, lastFrame));
	// Without a hold the timer ends with its clip: finishing on the last frame would flash the
	// finish state for a single frame.
	const finished = holdFrames > 0 && frame >= lastFrame;
	const progress = frame / lastFrame;
	// Half a frame of tolerance keeps rounded lengths at 29.97 fps from starting a second too high.
	const remaining = finished ? 0 : Math.ceil((duration - holdFrames - frame - 0.5) / fps);
	const seconds =
		settings.direction === 'down'
			? remaining
			: Math.floor((finished ? duration - holdFrames : frame) / fps);
	const fraction = settings.direction === 'down' ? 1 - progress : progress;
	let text = String(seconds);
	if (settings.format === 'percent') text = `${Math.round(fraction * 100)}%`;
	if (settings.format === 'clock') {
		const hours = Math.floor(seconds / 3600);
		text = `${hours ? `${hours}:` : ''}${String(Math.floor(seconds / 60) % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
	}
	if (finished && settings.finishText) text = settings.finishText;
	return {
		text,
		fraction,
		progress,
		finished,
		finishProgress: finished
			? Math.min(1, (localFrame - lastFrame) / Math.max(1, holdFrames - 1))
			: 0
	};
}
