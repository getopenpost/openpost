import { m } from '$lib/paraglide/messages';
import type { EasingType } from '$lib/video-editor/project/types';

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
