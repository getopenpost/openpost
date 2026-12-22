<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { Input } from '@openpost/ui/components/input';
	import {
		ColorRow,
		ControlRow,
		Disclosure,
		NumberControl,
		Section,
		SegmentedRow,
		SelectRow,
		SwitchRow
	} from '#lib/components/editor-density/index.ts';
	import { Button } from '@openpost/ui/components/button';
	import { showToast } from '#lib/toast.ts';
	import { timelineStore } from '../timeline/stores/timeline-store.svelte';
	import { execute } from '../timeline/commands/command-store.svelte';
	import { trimItemEnd, updateItemProperties } from '../timeline/actions/items';
	import type { TimelineItem } from '../project/types';
	import { timerStylePatch } from '../timers/actions';
	import { DISC_COLORS, timerTiming, type TimerSettings } from '../timers/timer';
	let {
		item,
		defaultOpen = true,
		onedit
	}: { item: TimelineItem; defaultOpen?: boolean; onedit: () => void } = $props();
	const activeSeconds = $derived(
		item.timer
			? timerTiming(item.timer, item.durationInFrames, timelineStore.fps).activeFrames /
					timelineStore.fps
			: 0
	);
	function update(patch: Partial<TimerSettings>): void {
		if (!item.timer) return;
		updateItemProperties(item.id, { timer: { ...item.timer, ...patch } }, 'UPDATE_TIMER');
		onedit();
	}
	function setStyle(style: TimerSettings['style']): void {
		updateItemProperties(item.id, timerStylePatch(item, style), 'UPDATE_TIMER');
		onedit();
	}
	function resize(seconds: number, hold = item.timer?.finishHoldSeconds ?? 0): void {
		if (
			!Number.isFinite(seconds) ||
			seconds <= 0 ||
			!Number.isFinite(hold) ||
			hold < 0 ||
			hold > 10
		)
			return;
		execute('RESIZE_TIMER', () => {
			if (!trimItemEnd(item.id, item.from + Math.round((seconds + hold) * timelineStore.fps))) {
				showToast(m.video_editor_repeat_blocked(), 'error');
				return;
			}
			update({ finishHoldSeconds: hold });
		});
	}
</script>

{#if item.timer}
	{@const timer = item.timer}
	<Section id="inspector.timer" label={m.video_editor_timer()} {defaultOpen}>
		<div class="flex flex-col px-2.5" data-testid="timer-properties">
			<SelectRow
				label={m.video_editor_timer_style()}
				value={timer.style}
				options={[
					{ value: 'numbers', label: m.video_editor_timer_numbers() },
					{ value: 'ring', label: m.video_editor_timer_ring() },
					{ value: 'disc', label: m.video_editor_timer_disc() },
					{ value: 'bar', label: m.video_editor_timer_bar() },
					{ value: 'bomb', label: m.video_editor_timer_bomb() },
					{ value: 'tomato', label: m.video_editor_timer_tomato() }
				]}
				onchange={(value) => setStyle(value as TimerSettings['style'])}
			/>
			<NumberControl
				label={m.video_editor_timer_length()}
				value={activeSeconds}
				min={0.1}
				max={3600}
				slider={false}
				step={0.1}
				unit="s"
				oncommit={(seconds) => resize(seconds)}
			/>
			<NumberControl
				label={m.video_editor_timer_hold()}
				value={timer.finishHoldSeconds ?? 0}
				defaultValue={0}
				min={0}
				max={10}
				step={0.1}
				unit="s"
				oncommit={(hold) => resize(activeSeconds, hold)}
			/>
			<SegmentedRow
				label={m.video_editor_timer_direction()}
				value={timer.direction}
				options={[
					{ value: 'down', label: m.common_countdown() },
					{ value: 'up', label: m.video_editor_timer_up() }
				]}
				onchange={(value) => update({ direction: value })}
			/>
			<SegmentedRow
				label={m.video_editor_timer_format()}
				value={timer.format}
				options={[
					{ value: 'clock', label: '00:00' },
					{ value: 'seconds', label: m.video_editor_timer_seconds() },
					{ value: 'percent', label: '%' }
				]}
				onchange={(value) => update({ format: value })}
			/>
			<ControlRow label={m.video_editor_timer_finish()} affordances={false}>
				<Input
					class="h-[var(--editor-22,22px)] w-full min-w-0 rounded bg-[var(--video-editor-field)] px-1.5 text-xs text-[var(--video-editor-field-text)]"
					aria-label={m.video_editor_timer_finish()}
					value={timer.finishText ?? ''}
					maxlength={40}
					onchange={(event) => update({ finishText: event.currentTarget.value })}
				/>
			</ControlRow>
			<SwitchRow
				label={m.video_editor_timer_warning_sound()}
				checked={timer.warningSound ?? false}
				onchange={(warningSound) => update({ warningSound })}
			/>
			<Disclosure label={m.video_editor_timer_display()}>
				<div class="flex flex-col">
					<SwitchRow
						label={m.video_editor_timer_show_value()}
						checked={timer.showValue !== false}
						onchange={(showValue) => update({ showValue })}
					/>
					{#if timer.style === 'ring' || timer.style === 'bar'}
						<ColorRow
							label={m.video_editor_timer_progress_color()}
							value={timer.progressColor ?? item.color ?? '#ffffff'}
							oncommit={(progressColor) => update({ progressColor })}
						/>
						<ColorRow
							label={m.video_editor_timer_track_color()}
							value={timer.trackColor ?? timer.progressColor ?? item.color ?? '#ffffff'}
							oncommit={(trackColor) => update({ trackColor })}
						/>
						<NumberControl
							label={m.video_editor_timer_track_opacity()}
							value={timer.trackOpacity ?? 0.2}
							defaultValue={0.2}
							min={0}
							max={1}
							step={0.01}
							displayScale={100}
							unit="%"
							oncommit={(trackOpacity) => update({ trackOpacity })}
						/>
						<NumberControl
							label={m.video_editor_timer_thickness()}
							value={timer.thickness ?? (timer.style === 'bar' ? 8 : 3.5)}
							min={1}
							max={25}
							step={0.5}
							oncommit={(thickness) => update({ thickness })}
						/>
						<NumberControl
							label={m.video_editor_timer_segments()}
							value={timer.segments ?? 1}
							defaultValue={1}
							min={1}
							max={60}
							step={1}
							oncommit={(segments) => update({ segments: Math.round(segments) })}
						/>
						{#if timer.style === 'ring'}
							<NumberControl
								label={m.video_editor_timer_start_angle()}
								value={timer.startAngle ?? -90}
								defaultValue={-90}
								min={-360}
								max={360}
								step={1}
								unit="°"
								oncommit={(startAngle) => update({ startAngle })}
							/>
						{/if}
						<SwitchRow
							label={m.video_editor_camera_rounded()}
							checked={timer.rounded !== false}
							onchange={(rounded) => update({ rounded })}
						/>
					{:else if timer.style === 'disc'}
						<ColorRow
							label={m.video_editor_timer_ring_color()}
							value={timer.progressColor ?? DISC_COLORS.ring}
							oncommit={(progressColor) => update({ progressColor })}
						/>
						<ColorRow
							label={m.video_editor_timer_body_color()}
							value={timer.bodyColor ?? DISC_COLORS.body}
							oncommit={(bodyColor) => update({ bodyColor })}
						/>
						<ColorRow
							label={m.video_editor_timer_accent_color()}
							value={timer.accentColor ?? DISC_COLORS.knob}
							oncommit={(accentColor) => update({ accentColor })}
						/>
					{:else if timer.style === 'bomb' || timer.style === 'tomato'}
						<ColorRow
							label={m.video_editor_timer_body_color()}
							value={timer.bodyColor ?? (timer.style === 'tomato' ? '#e94025' : '#35404e')}
							oncommit={(bodyColor) => update({ bodyColor })}
						/>
						<ColorRow
							label={m.video_editor_timer_accent_color()}
							value={timer.accentColor ?? (timer.style === 'tomato' ? '#498632' : '#ffc454')}
							oncommit={(accentColor) => update({ accentColor })}
						/>
						<SwitchRow
							label={m.video_editor_timer_finish_effect()}
							checked={timer.finishEffect !== false}
							onchange={(finishEffect) => update({ finishEffect })}
						/>
					{/if}
					<Button
						size="xs"
						variant="ghost"
						class="self-start"
						onclick={() =>
							update({
								progressColor: undefined,
								trackColor: undefined,
								trackOpacity: undefined,
								thickness: undefined,
								segments: undefined,
								startAngle: undefined,
								rounded: undefined,
								showValue: undefined,
								bodyColor: undefined,
								accentColor: undefined,
								finishEffect: undefined
							})}>{m.common_reset()}</Button
					>
				</div>
			</Disclosure>
		</div>
	</Section>
{/if}
