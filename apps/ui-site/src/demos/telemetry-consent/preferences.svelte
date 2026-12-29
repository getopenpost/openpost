<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import TelemetryConsent from '@openpost/ui/components/telemetry-consent';

	function show() {
		window.dispatchEvent(new CustomEvent('openpost:telemetry-preferences'));
	}
</script>

<Button variant="outline" onclick={show}>Analytics preferences</Button>
<TelemetryConsent
	title="Usage analytics"
	description="Help us see which features people use."
	allowLabel="Allow"
	offLabel="Decline"
	optionsLabel="More options"
	cookielessDescription="Count visits without storing a cookie for analytics."
	cookielessLabel="Allow without cookies"
	privacyLabel="Privacy"
	privacyHref="https://openpo.st/privacy"
	closeLabel="Close"
/>
