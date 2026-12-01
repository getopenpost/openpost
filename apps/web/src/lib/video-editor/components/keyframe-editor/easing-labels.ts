import { m } from '#lib/paraglide/messages.js';
import type { EasingType } from '#lib/video-editor/project/types.ts';

/** Display name for every easing in the shared vocabulary. */
export function easingLabel(easing: EasingType): string {
	switch (easing) {
		case 'linear':
			return m.video_editor_easing_linear();
		case 'hold':
			return m.video_editor_easing_hold();
		case 'smooth':
			return m.video_editor_easing_smooth();
		case 'ease-in':
			return m.video_editor_easing_ease_in();
		case 'ease-out':
			return m.video_editor_easing_ease_out();
		case 'snappy':
			return m.video_editor_easing_snappy();
		case 'anticipate':
			return m.video_editor_easing_anticipate();
		case 'overshoot':
			return m.video_editor_easing_overshoot();
		case 'gentle-spring':
			return m.video_editor_easing_gentle_spring();
		case 'bouncy-spring':
			return m.video_editor_easing_bouncy_spring();
		case 'snappy-spring':
			return m.video_editor_easing_snappy_spring();
		case 'wobbly-spring':
			return m.video_editor_easing_wobbly_spring();
		case 'cubic-bezier':
			return m.video_editor_easing_custom_curve();
		case 'spring':
			return m.video_editor_easing_custom_spring();
	}
}

/** One sentence on how an easing moves, for tooltips. */
export function easingHint(easing: EasingType): string {
	switch (easing) {
		case 'linear':
			return m.video_editor_easing_hint_linear();
		case 'hold':
			return m.video_editor_easing_hint_hold();
		case 'smooth':
			return m.video_editor_easing_hint_smooth();
		case 'ease-in':
			return m.video_editor_easing_hint_ease_in();
		case 'ease-out':
			return m.video_editor_easing_hint_ease_out();
		case 'snappy':
			return m.video_editor_easing_hint_snappy();
		case 'anticipate':
			return m.video_editor_easing_hint_anticipate();
		case 'overshoot':
			return m.video_editor_easing_hint_overshoot();
		case 'gentle-spring':
			return m.video_editor_easing_hint_gentle_spring();
		case 'bouncy-spring':
			return m.video_editor_easing_hint_bouncy_spring();
		case 'snappy-spring':
			return m.video_editor_easing_hint_snappy_spring();
		case 'wobbly-spring':
			return m.video_editor_easing_hint_wobbly_spring();
		case 'cubic-bezier':
			return m.video_editor_easing_hint_custom_curve();
		case 'spring':
			return m.video_editor_easing_hint_custom_spring();
	}
}
