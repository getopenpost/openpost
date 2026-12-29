import { afterEach, expect, it, vi } from 'vitest';
import { writeClipboardText } from './clipboard';

afterEach(() => vi.unstubAllGlobals());

function fallback() {
	const textarea = {
		value: '',
		style: {},
		setAttribute: vi.fn(),
		select: vi.fn(),
		remove: vi.fn()
	};
	const copy = vi.fn(() => true);
	const focus = vi.fn();
	vi.stubGlobal('document', {
		body: { appendChild: vi.fn() },
		createElement: () => textarea,
		execCommand: copy,
		activeElement: { focus }
	});
	return { textarea, copy, focus };
}

it('falls back when reading clipboard permission throws and returns focus to the caller', async () => {
	const { copy, textarea, focus } = fallback();
	vi.stubGlobal('navigator', {
		get clipboard() {
			throw new DOMException('Blocked', 'SecurityError');
		}
	});
	await writeClipboardText('draft');
	expect(copy).toHaveBeenCalledWith('copy');
	expect(textarea.value).toBe('draft');
	expect(textarea.remove).toHaveBeenCalledOnce();
	expect(focus).toHaveBeenCalledOnce();
});

it('removes private text even when selection fails in an insecure context', async () => {
	vi.stubGlobal('navigator', {});
	const { textarea, copy } = fallback();
	textarea.select.mockImplementation(() => {
		throw new Error('selection failed');
	});
	await expect(writeClipboardText('private')).rejects.toThrow('selection failed');
	expect(copy).not.toHaveBeenCalled();
	expect(textarea.remove).toHaveBeenCalledOnce();
});
