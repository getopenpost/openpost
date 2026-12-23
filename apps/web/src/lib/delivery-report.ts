import type { components } from '#lib/api/types.js';
import { deliveryStateLabel } from '#lib/delivery-presentation.ts';
import { m } from '#lib/paraglide/messages.js';

type Destination = NonNullable<components['schemas']['PublicationResponse']['renditions']>[number];

// Keep the report and timeline searchable by the same fields as the provider log.
export function mediaFailureDetails(media: components['schemas']['ProviderMediaFailure']) {
	const details = [`operation=${media.operation}`];
	if (media.item) details.push(`media_item=${media.item}`);
	if (media.trace_id) details.push(`trace_id=${media.trace_id}`);
	return details.join(' ');
}

/** What went wrong in an earlier attempt, from its kind. The code stays under Delivery details. */
export function pastFailureMessage(kind: string | undefined, platform: string) {
	if (kind === 'billing_required') return m.publication_failure_plan();
	if (!platform) return m.activity_unknown_failure();
	switch (kind) {
		case 'validation':
			return m.publication_failure_rejected({ platform });
		case 'auth_expired':
		case 'reconnect_required':
			return m.publication_failure_connection({ platform });
		case 'permission':
			return m.publication_failure_permission({ platform });
		case 'duplicate_content':
			return m.publication_failure_duplicate({ platform });
		case 'rate_limited':
			return m.publication_failure_limited({ platform });
		case 'network':
			return m.publication_failure_unreachable({ platform });
		case 'provider_server':
			return m.publication_failure_network_problem({ platform });
		case 'provider_processing':
			return m.publication_failure_media({ platform });
		default:
			return m.activity_unknown_failure();
	}
}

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
		if (delivery?.media_failure) lines.push(mediaFailureDetails(delivery.media_failure));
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
