import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorAgentPresence } from './agent-presence.svelte';

describe('editor agent presence', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('shows nothing when only this browser is registered with the relay', () => {
		const presence = new EditorAgentPresence(1000);
		presence.onRelayStatus('connected');
		expect(presence.state).toBe('none');
	});

	it('shows an agent while it works and for an idle window afterwards', () => {
		const presence = new EditorAgentPresence(1000);
		presence.onRelayStatus('connected');
		presence.onRelayStatus('working');
		expect(presence.state).toBe('working');
		presence.onRelayStatus('connected');
		expect(presence.state).toBe('attached');
		vi.advanceTimersByTime(999);
		expect(presence.state).toBe('attached');
		vi.advanceTimersByTime(1);
		expect(presence.state).toBe('none');
	});

	it('keeps the agent attached while operations keep arriving', () => {
		const presence = new EditorAgentPresence(1000);
		presence.onRelayStatus('working');
		presence.onRelayStatus('connected');
		vi.advanceTimersByTime(800);
		presence.onRelayStatus('working');
		presence.onRelayStatus('connected');
		vi.advanceTimersByTime(800);
		expect(presence.state).toBe('attached');
	});

	it('drops the agent when the relay disconnects', () => {
		const presence = new EditorAgentPresence(1000);
		presence.onRelayStatus('working');
		presence.onRelayStatus('disconnected');
		expect(presence.state).toBe('none');
		presence.onRelayStatus('connected');
		expect(presence.state).toBe('none');
	});
});
