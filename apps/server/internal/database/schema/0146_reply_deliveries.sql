-- A reply used to take the place of its post here, so a live post could look
-- refused and open the reply. The post keeps its status, identity and address in
-- renditions.
DELETE FROM provider_deliveries AS delivery
USING provider_write_attempts AS attempt
WHERE attempt.id = delivery.current_attempt_id AND attempt.operation = 'reply';
