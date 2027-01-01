import { expect, it } from 'vitest';
import { signedInPath, signInPath, signUpPath } from './purchase-choice.ts';

const origin = 'https://app.example';
const plan = 'plan=team&billing_period=annual&purchase_choice=token';
const at = (path: string) => new URL(path, origin);

it('keeps the plan and destination while someone moves between sign-up and sign-in', () => {
	const signUp = `/register?${plan}&redirect=%2Fcalendar%3Fview%3Dweek`;
	const signIn = signInPath(at(signUp));
	expect(signIn).toBe(`/login?${plan}&redirect=%2Fcalendar%3Fview%3Dweek`);
	expect(signUpPath(at(signIn))).toBe(signUp);
	expect(signedInPath(at(signIn))).toBe(`/onboarding?${plan}&redirect=%2Fcalendar%3Fview%3Dweek`);
});

it('takes the plan out of a redirect to setup or checkout, so setup never ends at itself', () => {
	for (const page of ['onboarding', 'checkout']) {
		const redirect = encodeURIComponent(`/${page}?${plan}&redirect=%2Fcalendar`);
		expect(signUpPath(at(`/login?redirect=${redirect}`))).toBe(
			`/register?${plan}&redirect=%2Fcalendar`
		);
	}
	expect(signUpPath(at('/login?redirect=%2Fonboarding'))).toBe('/register');
});

it('leaves invitations, plain sign-in and foreign addresses alone', () => {
	const invitation = '%2Finvite%3Ftoken%3Dabc';
	expect(signUpPath(at(`/login?redirect=${invitation}`))).toBe(`/register?redirect=${invitation}`);
	expect(signedInPath(at(`/login?${plan}&redirect=${invitation}`))).toBe('/invite?token=abc');
	expect(signedInPath(at('/login'))).toBe('/');
	expect(signUpPath(at('/login?redirect=https%3A%2F%2Fevil.example&oidc_error=x'))).toBe(
		'/register'
	);
});
