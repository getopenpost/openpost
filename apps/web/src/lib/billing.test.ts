import { describe, expect, it } from 'vitest';
import {
	billingPeriodFromSearchParams,
	checkoutPathForPlan,
	normalizeBillingPeriod,
	normalizeHostedPlanID,
	paddleTransactionIDFromSearchParams
} from './billing';
import {
	billingPortalBody,
	parseBillingRecoveryStatus,
	requiresBillingRecovery
} from './billing-recovery';
import { purchaseChoiceErrorCode } from './purchase-choice';

describe('hosted billing catalog', () => {
	it('rejects unknown plans instead of selecting Solo', () => {
		expect(normalizeHostedPlanID('AGENCY')).toBe('agency');
		expect(normalizeHostedPlanID('enterprise')).toBe('');
		expect(normalizeHostedPlanID('starter')).toBe('');
		expect(normalizeHostedPlanID('pro')).toBe('');
	});

	it('accepts only canonical monthly and annual billing periods', () => {
		expect(normalizeBillingPeriod('annual')).toBe('annual');
		expect(billingPeriodFromSearchParams(new URLSearchParams('billing_period=annual'))).toBe(
			'annual'
		);
		expect(normalizeBillingPeriod('yearly')).toBe('');
		expect(normalizeBillingPeriod('quarterly')).toBe('');
		expect(billingPeriodFromSearchParams(new URLSearchParams())).toBe('');
	});

	it('builds an internal checkout path with a safe plan and billing period', () => {
		expect(checkoutPathForPlan('team', 'annual')).toBe('/checkout?plan=team&billing_period=annual');
		expect(checkoutPathForPlan('unknown', 'annual')).toBe('');
		expect(checkoutPathForPlan('founder', 'yearly')).toBe('');
	});

	it('accepts only Paddle transaction IDs from managed payment links', () => {
		expect(
			paddleTransactionIDFromSearchParams(
				new URLSearchParams('_ptxn=txn_01jmanagedcheckout123456789')
			)
		).toBe('txn_01jmanagedcheckout123456789');
		expect(
			paddleTransactionIDFromSearchParams(new URLSearchParams('_ptxn=not-a-transaction'))
		).toBe('');
		expect(paddleTransactionIDFromSearchParams(new URLSearchParams())).toBe('');
	});
});

describe('billing recovery', () => {
	function status(providerStatus: string, accessRestricted: boolean) {
		return {
			organization_id: 'organization-1',
			workspace_id: 'workspace-1',
			status: providerStatus,
			can_manage_billing: true,
			access_restricted: accessRestricted
		};
	}

	describe('billing recovery', () => {
		it('requires canonical past-due status and restricted access', () => {
			expect(requiresBillingRecovery(status('past_due', true))).toBe(true);
			expect(requiresBillingRecovery(status('PAST_DUE', true))).toBe(true);
			expect(requiresBillingRecovery(status('active', false))).toBe(false);
			expect(requiresBillingRecovery(status('past_due', false))).toBe(false);
			expect(requiresBillingRecovery(undefined)).toBe(false);
		});

		it('builds purpose-specific portal requests', () => {
			expect(billingPortalBody('workspace-1', 'update_payment_method')).toEqual({
				workspace_id: 'workspace-1',
				purpose: 'update_payment_method'
			});
			expect(billingPortalBody('workspace-1')).toEqual({
				workspace_id: 'workspace-1',
				purpose: 'manage'
			});
			expect(billingPortalBody('workspace-1', 'invoices')).toEqual({
				workspace_id: 'workspace-1',
				purpose: 'invoices'
			});
			expect(billingPortalBody('workspace-1', 'billing_details')).toEqual({
				workspace_id: 'workspace-1',
				purpose: 'billing_details'
			});
			expect(billingPortalBody('workspace-1', 'cancel_subscription')).toEqual({
				workspace_id: 'workspace-1',
				purpose: 'cancel_subscription'
			});
		});

		it('accepts only a complete workspace-scoped recovery status', () => {
			expect(parseBillingRecoveryStatus(status('past_due', true))).toMatchObject(
				status('past_due', true)
			);
			expect(
				parseBillingRecoveryStatus({ ...status('past_due', true), organization_id: '' })
			).toBeNull();
			expect(
				parseBillingRecoveryStatus({ ...status('past_due', true), workspace_id: '' })
			).toBeNull();
			expect(
				parseBillingRecoveryStatus({
					...status('past_due', true),
					can_manage_billing: 'yes'
				})
			).toBeNull();
			expect(parseBillingRecoveryStatus(null)).toBeNull();
		});
	});
});

describe('purchase choice API errors', () => {
	it('uses the stable problem type instead of localized detail text', () => {
		expect(
			purchaseChoiceErrorCode({
				type: 'urn:openpost:problem:purchase-choice:expired',
				detail: 'La selección ya no está disponible.'
			})
		).toBe('expired');
		expect(
			purchaseChoiceErrorCode({
				type: 'urn:openpost:problem:purchase-choice:mismatch',
				detail: 'Copy can change without changing behavior.'
			})
		).toBe('mismatch');
	});

	it('fails closed for unknown or absent problem types', () => {
		expect(purchaseChoiceErrorCode({ detail: 'purchase choice has expired' })).toBe('unavailable');
		expect(
			purchaseChoiceErrorCode({
				type: 'urn:openpost:problem:purchase-choice:new-case',
				detail: 'A future case'
			})
		).toBe('unavailable');
	});
});
