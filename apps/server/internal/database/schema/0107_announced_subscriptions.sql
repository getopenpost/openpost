-- What the billing channel was last told about each subscription. Paddle sends
-- several events for one change, so a message goes out only when the
-- subscription differs from this. Existing subscriptions start as already told.
ALTER TABLE billing_subscriptions ADD COLUMN announced jsonb NOT NULL DEFAULT '{}';
UPDATE billing_subscriptions SET announced = jsonb_build_object(
	'subscription_id', provider_subscription_id,
	'price_id', coalesce(provider_price_id, ''),
	'status', status,
	'canceling', cancel_at_period_end
);
