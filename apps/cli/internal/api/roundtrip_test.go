package api

// #386: --json re-encodes CLI structs. Check fixtures and their round trips
// against the served schema so new fields cannot silently disappear.

import (
	"encoding/json"
	"os"
	"sync"
	"testing"
)

// intentionallyOmittedSchemaKeys lists OpenAPI properties the CLI
// deliberately does not project, with the reason for each omission.
// Everything else declared by the schema must survive the round trip.
var intentionallyOmittedSchemaKeys = map[string]map[string]string{
	// $schema is JSON-Schema metadata (a URL to the schema document
	// itself), not resource data. No --json consumer needs it.
	"PublicationResponse": {"$schema": "JSON-Schema document URL, not resource data"},
	"AccountResponse":     {"$schema": "JSON-Schema document URL, not resource data"},
	"JobResponse":         {"$schema": "JSON-Schema document URL, not resource data"},
}

type responseSchema struct {
	Properties map[string]json.RawMessage `json:"properties"`
}

var readSchemas = sync.OnceValues(func() (map[string]responseSchema, error) {
	raw, err := os.ReadFile("../../../web/openapi.json")
	if err != nil {
		return nil, err
	}
	var spec struct {
		Components struct {
			Schemas map[string]responseSchema `json:"schemas"`
		} `json:"components"`
	}
	err = json.Unmarshal(raw, &spec)
	return spec.Components.Schemas, err
})

func openAPIProperties(t *testing.T, schemaName string) map[string]json.RawMessage {
	t.Helper()
	schemas, err := readSchemas()
	if err != nil {
		t.Fatalf("load OpenAPI spec: %v", err)
	}
	schema, ok := schemas[schemaName]
	if !ok {
		t.Fatalf("OpenAPI schema %q not found", schemaName)
	}
	return schema.Properties
}

func roundTrip(t *testing.T, payload string, v any) map[string]any {
	t.Helper()
	if err := json.Unmarshal([]byte(payload), v); err != nil {
		t.Fatalf("decode into %T: %v", v, err)
	}
	remarshalled, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("re-marshal %T: %v", v, err)
	}
	var out map[string]any
	if err := json.Unmarshal(remarshalled, &out); err != nil {
		t.Fatalf("re-emitted %T is not a JSON object: %v", v, err)
	}
	return out
}

// assertFaithfulProjection fails listing every schema-declared key that
// the round trip dropped (fixture gaps are reported separately so a bad
// fixture cannot be mistaken for a struct gap).
func assertFaithfulProjection(t *testing.T, schemaName, payload string, v any) map[string]any {
	t.Helper()
	var fixture map[string]any
	if err := json.Unmarshal([]byte(payload), &fixture); err != nil {
		t.Fatalf("fixture is not valid JSON: %v", err)
	}
	assertKeysPresent(t, schemaName, fixture, "fixture")
	out := roundTrip(t, payload, v)
	assertKeysPresent(t, schemaName, out, "CLI JSON")
	return out
}

func nestedObject(t *testing.T, parent map[string]any, key string) map[string]any {
	t.Helper()
	raw, ok := parent[key]
	if !ok {
		t.Fatalf("re-emitted payload has no %q to descend into", key)
	}
	obj, ok := raw.(map[string]any)
	if !ok {
		t.Fatalf("re-emitted %q is %T, want object", key, raw)
	}
	return obj
}

func nestedArrayItem(t *testing.T, parent map[string]any, key string) map[string]any {
	t.Helper()
	raw, ok := parent[key]
	if !ok {
		t.Fatalf("re-emitted payload has no %q to descend into", key)
	}
	arr, ok := raw.([]any)
	if !ok {
		t.Fatalf("re-emitted %q is %T, want array", key, raw)
	}
	if len(arr) == 0 {
		t.Fatalf("re-emitted %q is empty, want at least 1 item", key)
	}
	obj, ok := arr[0].(map[string]any)
	if !ok {
		t.Fatalf("re-emitted %q[0] is %T, want object", key, arr[0])
	}
	return obj
}

func assertKeysPresent(t *testing.T, schemaName string, obj map[string]any, context string) {
	t.Helper()
	want := openAPIProperties(t, schemaName)
	omitted := intentionallyOmittedSchemaKeys[schemaName]
	var dropped []string
	for key := range want {
		if omitted[key] != "" {
			continue
		}
		if _, ok := obj[key]; !ok {
			dropped = append(dropped, key)
		}
	}
	if len(dropped) > 0 {
		t.Fatalf("%s drops %s %v", context, schemaName, dropped)
	}
}

const fullPublicationFixture = `{
	"id": "pub_1",
	"workspace_id": "ws_1",
	"created_by": "user_1",
	"creation_source": "web",
	"creation_preset": "announcement",
	"title": "Launch day",
	"intent": "announce",
	"content_profile": "post",
	"source_text": "We launched.",
	"source_url": "https://example.com/launch",
	"goal": "awareness",
	"audience": "founders",
	"metadata": {"campaign": "launch"},
	"status": "draft",
	"corrects_publication_id": "pub_0",
	"copied_from": {"platform": "bluesky", "account_id": "acc_0", "url": "https://bsky.app/profile/founder.example/post/3k"},
	"headline_metric": {"kind": "views", "value": 1200},
	"revision": 3,
	"random_delay_minutes": 15,
	"random_delay_inherited": true,
	"social_set_id": "set_1",
	"review_state": "pending",
	"review_id": "rev_1",
	"review_epoch": 2,
	"repost_override": {"mode": "custom", "rule": {"cadence": "weekly"}, "target_account_ids": ["acc_1"]},
	"failure_dismissed_at": "2026-07-05T10:00:00Z",
	"scheduled_at": "2026-07-06T10:00:00Z",
	"actual_run_at": "2026-07-06T10:01:00Z",
	"created_at": "2026-07-04T21:00:00Z",
	"updated_at": "2026-07-04T22:00:00Z",
	"segments": [
		{
			"id": "seg_1",
			"position": 0,
			"body": "We launched.",
			"title": "Launch",
			"description": "Launch post",
			"settings": {"link": "https://example.com"},
			"url": "https://example.com/launch",
			"media": [
				{
					"id": "med_1",
					"mime_type": "image/png",
					"size": 42,
					"original_filename": "launch.png",
					"width": 32,
					"height": 18,
					"duration_ms": 0,
					"frame_rate": 0,
					"aspect_ratio": "16:9",
					"dominant_type": "image",
					"analysis_status": "done",
					"public_url_ready": true,
					"public_url_status": 200,
					"url": "/media/med_1",
					"alt_text": "launch art",
					"role": "inline",
					"settings": {"crop": "fill"},
					"display_order": 1,
					"thumbnail_timestamp_ms": 1500,
					"poster_thumbnail_url": "/media/med_1/poster",
					"analysis_error": "none",
					"public_url_checked_at": "2026-07-04T21:30:00Z",
					"public_url_error": "none"
				}
			]
		}
	],
	"renditions": [
		{
			"id": "rend_1",
			"publication_id": "pub_1",
			"social_account_id": "acc_1",
			"account": {"platform": "x", "display_name": "@founder", "username": "founder", "avatar_url": "https://cdn.example/founder.jpg"},
			"target_key": "x:handle",
			"platform": "x",
			"profile": "post",
			"output_profile": "x-post",
			"format_locked": true,
			"body": "We launched.",
			"title": "Launch",
			"description": "Launch post",
			"settings": {"thread": false},
			"status": "draft",
			"schedule_override": "2026-07-06T11:00:00Z",
			"delivery": {
				"target_key": "x:handle",
				"state": "pending",
				"current_attempt_id": "att_1",
				"current_attempt_number": 1,
				"current_attempt_created_at": "2026-07-04T21:00:00Z",
				"recovery_action": "none",
				"error_kind": "provider",
				"error_code": "E_TIMEOUT",
				"error_http_status": 502,
				"media_failure": {"operation": "container_status", "item": 7, "trace_id": "ref-7"},
				"external_id": "ext_1",
				"external_url": "https://x.com/i/1",
				"last_reconciled_at": "2026-07-04T21:05:00Z",
				"next_reconciliation_at": "2026-07-04T22:05:00Z",
				"terminal_reason": "none"
			},
			"segments": [
				{
					"id": "rseg_1",
					"publication_segment_id": "seg_1",
					"position": 0,
					"body": "We launched.",
					"body_override": "We launched!",
					"title": "Launch",
					"title_override": "Launch!",
					"description": "Launch post",
					"description_override": "Launch post!",
					"url": "https://example.com/launch",
					"url_override": "https://example.com/launch2",
					"media_inherited": true,
					"settings": {"thread": false},
					"status": "draft",
					"error_retryable": true,
					"error_message": "timeout",
					"error_kind": "provider",
					"error_code": "E_TIMEOUT",
					"error_http_status": 502,
					"error_retry_at": "2026-07-04T21:10:00Z",
					"error_action": "retry",
					"external_id": "ext_1",
					"external_url": "https://x.com/i/1",
					"media": [],
					"output_media": [
						{
							"id": "med_1",
							"mime_type": "image/png",
							"size": 42,
							"original_filename": "launch.png",
							"width": 32,
							"height": 18,
							"duration_ms": 0,
							"frame_rate": 0,
							"aspect_ratio": "16:9",
							"dominant_type": "image",
							"analysis_status": "done",
							"public_url_ready": true,
							"public_url_status": 200,
							"url": "/media/med_1",
							"alt_text": "launch art",
							"role": "generated",
							"settings": {},
							"display_order": 0,
							"thumbnail_timestamp_ms": 0,
							"poster_thumbnail_url": "",
							"analysis_error": "none",
							"public_url_checked_at": "",
							"public_url_error": "none"
						}
					],
					"first_comment": {
						"status": "failed",
						"external_id": "comment_1",
						"error_message": "timeout",
						"error_kind": "provider",
						"error_code": "E_TIMEOUT",
						"error_http_status": 502
					},
					"source_overrides": [
						{
							"publication_segment_id": "seg_1",
							"body_override": "@alice",
 "mentions": {"version":1,"spans":[{"start":0,"end":6,"text":"@alice","target":{"provider":"bluesky","kind":"person","id":"did:plc:ewvi7nxzyoun6zhxrhs64oiz"}}]},
							"media_inherited": true,
							"media": [{"media_id": "med_1", "role": "inline", "alt_text": "launch art"}]
						}
					]
				}
			],
			"media": [],
			"external_id": "ext_1",
			"external_url": "https://x.com/i/1",
			"remote_unavailable_at": "2026-07-14T16:30:00Z",
			"refused_parts": ["thumbnail"],
			"error_message": "timeout",
			"error_kind": "provider",
			"error_code": "E_TIMEOUT",
			"error_http_status": 502,
			"error_retryable": true,
			"error_retry_at": "2026-07-04T21:10:00Z",
			"error_action": "retry"
		}
	],
	"media": []
}`

func TestPublicationJSONProjectionMatchesOpenAPI(t *testing.T) {
	t.Parallel()
	var pub Publication
	out := assertFaithfulProjection(t, "PublicationResponse", fullPublicationFixture, &pub)

	// Nested projections must be faithful too: publication segments and
	// their media, the repost override, and every rendition subtree.
	assertKeysPresent(t, "PublicationSegmentResponse",
		nestedArrayItem(t, out, "segments"), "publication.segments[0]")
	assertKeysPresent(t, "MediaSummary",
		nestedArrayItem(t, nestedArrayItem(t, out, "segments"), "media"),
		"publication.segments[0].media[0]")
	assertKeysPresent(t, "Override",
		nestedObject(t, out, "repost_override"), "publication.repost_override")
	assertKeysPresent(t, "CopiedFrom",
		nestedObject(t, out, "copied_from"), "publication.copied_from")

	rendition := nestedArrayItem(t, out, "renditions")
	assertKeysPresent(t, "RenditionResponse", rendition, "publication.renditions[0]")
	assertKeysPresent(t, "RenditionAccountIdentity", nestedObject(t, rendition, "account"), "publication.renditions[0].account")
	delivery := nestedObject(t, rendition, "delivery")
	assertKeysPresent(t, "ProviderDeliveryResponse", delivery, "publication.renditions[0].delivery")
	assertKeysPresent(t, "ProviderMediaFailure",
		nestedObject(t, delivery, "media_failure"), "publication.renditions[0].delivery.media_failure")

	segment := nestedArrayItem(t, rendition, "segments")
	assertKeysPresent(t, "RenditionSegmentResponse", segment,
		"publication.renditions[0].segments[0]")
	assertKeysPresent(t, "FirstCommentResponse",
		nestedObject(t, segment, "first_comment"), "publication.renditions[0].segments[0].first_comment")
	assertKeysPresent(t, "RenditionSourceOverride",
		nestedArrayItem(t, segment, "source_overrides"),
		"publication.renditions[0].segments[0].source_overrides[0]")
}

func TestWorkspaceJSONProjectionMatchesOpenAPI(t *testing.T) {
	t.Parallel()
	const fixture = `{
		"id": "ws_1",
		"organization_id": "org_1",
		"organization_name": "Acme",
		"organization_role": "owner",
		"name": "Acme workspace",
		"avatar_url": "https://example.com/avatar.png",
		"color": "dither",
		"created_at": "2026-07-04T21:00:00Z",
		"role": "admin",
		"can_edit": true,
		"can_connect": true,
		"can_approve": true,
		"review_only_access": false,
		"client_reviews_enabled": true,
		"plan_required": true,
		"sso_required": false,
		"sso_authenticated": true,
		"sso_identity_linked": true,
		"sso_provider_id": "sso_1",
		"sso_provider_name": "Example SSO"
	}`
	var ws Workspace
	assertFaithfulProjection(t, "WorkspaceResponse", fixture, &ws)
}

func TestSocialAccountJSONProjectionMatchesOpenAPI(t *testing.T) {
	t.Parallel()
	const fixture = `{
		"id": "acc_1",
		"slug": "main-instagram",
		"platform": "instagram",
		"publishing_backend": "zernio",
		"zernio_managed": true,
		"account_id": "ig_handle",
		"account_username": "@rodrigo",
		"account_kind": "person",
		"account_avatar_url": "https://example.com/avatar.png",
		"alias": "Main",
		"instance_url": "",
		"is_active": true,
		"thread_replies_supported": false,
		"messaging_supported": false,
		"messaging_only": true,
		"messages_enabled": false,
		"limit_profile": "standard",
		"capability_checked_at": "2026-07-04T21:00:00Z",
		"fediverse_software": "mastodon",
		"grant_destination_count": 1,
		"shared_grant": false,
		"provider_installation_id": "inst_1"
	}`
	var acc SocialAccount
	assertFaithfulProjection(t, "AccountResponse", fixture, &acc)
}

func TestJobJSONProjectionMatchesOpenAPI(t *testing.T) {
	t.Parallel()
	const fixture = `{
		"id": "job_1",
		"type": "publish",
		"payload": "{\"publication_id\":\"pub_1\"}",
		"status": "pending",
		"run_at": "2026-07-06T10:00:00Z",
		"attempts": 0,
		"max_attempts": 5,
		"last_error": "worker timeout",
		"created_at": "2026-07-04T21:00:00Z",
		"publication_id": "pub_1",
		"rendition_id": "rnd_1",
		"platform": "tiktok",
		"locked_at": "2026-07-04T21:01:00Z"
	}`
	var job Job
	assertFaithfulProjection(t, "JobResponse", fixture, &job)
}
