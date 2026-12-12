import type { components } from '#lib/api/types.js';
import { deliveryStateLabel } from '#lib/delivery-presentation.ts';
import { m } from '#lib/paraglide/messages.js';

type Destination = NonNullable<components['schemas']['PublicationResponse']['renditions']>[number];

export function buildDeliveryReport(
	post: {
		id: string;
		created_at: string;
		scheduled_at?: string;
		destinations: Destination[];
	},
	destinationName: (destination: Destination) => string
) {
	const lines = [
		m.activity_report_heading(),
		`${m.common_post()}: ${post.id}`,
		`${m.media_created()}: ${post.created_at}`
	];
	if (post.scheduled_at) lines.push(`${m.activity_report_scheduled()}: ${post.scheduled_at}`);
	for (const destination of post.destinations) {
		const delivery = destination.delivery;
		lines.push(
			'',
			`${m.common_account()}: ${destinationName(destination)} (${destination.platform})`,
			`${m.common_status()}: ${deliveryStateLabel(delivery?.state || destination.status)}`
		);
		if (destination.error_message) {
			lines.push(`${m.activity_report_reason()}: ${destination.error_message}`);
		}
		const kind = delivery?.error_kind || destination.error_kind;
		const code = delivery?.error_code || destination.error_code;
		if (kind || code) {
			const status = delivery?.error_http_status || destination.error_http_status;
			const detail =
				kind && code ? m.publication_delivery_failure_detail({ kind, code }) : kind || code;
			lines.push(`${m.activity_report_error_code()}: ${detail}${status ? ` (${status})` : ''}`);
		}
		const media = delivery?.media_failure;
		if (media) {
			// Match the provider log fields so support can find the same request.
			const details = [`operation=${media.operation}`];
			if (media.item) details.push(`media_item=${media.item}`);
			if (media.trace_id) details.push(`trace_id=${media.trace_id}`);
			lines.push(details.join(' '));
		}
		if (delivery?.current_attempt_created_at) {
			lines.push(
				m.publication_delivery_attempt_number({
					number: delivery.current_attempt_number,
					date: delivery.current_attempt_created_at
				})
			);
		}
	}
	return lines.join('\n');
}
