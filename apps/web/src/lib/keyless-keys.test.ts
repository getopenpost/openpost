import { expect, it } from 'vitest';
import { installKeylessKeyFilter } from './keyless-keys.ts';

it('keeps key events without a key from every handler and lets real keys through', () => {
	const target = new EventTarget();
	const keys: string[] = [];
	const remove = installKeylessKeyFilter(target);
	for (const type of ['keydown', 'keyup'])
		target.addEventListener(type, (event) => {
			if (!('key' in event)) throw new TypeError('no key');
			keys.push(String(event.key).toLowerCase());
		});
	for (const type of ['keydown', 'keyup']) {
		target.dispatchEvent(new Event(type));
		target.dispatchEvent(Object.assign(new Event(type), { key: 'K' }));
	}
	expect(keys).toEqual(['k', 'k']);

	remove();
	target.addEventListener('keydown', () => keys.push('reached'));
	target.dispatchEvent(Object.assign(new Event('keydown'), { key: 'J' }));
	expect(keys).toEqual(['k', 'k', 'j', 'reached']);
});
