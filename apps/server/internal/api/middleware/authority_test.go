package middleware

import (
	"encoding/json"
	"reflect"
	"strconv"
	"testing"
	"time"

	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
)

// Every principal field either round trips through a stored actor or has an
// explicit reason to stay out of durable work.
func TestPrincipalAuthorityRoundTrip(t *testing.T) {
	var p Principal
	fields := reflect.ValueOf(&p).Elem()
	for i := range fields.NumField() {
		require.Equal(t, reflect.String, fields.Field(i).Kind(), "decide whether Principal.%s belongs in stored authority", fields.Type().Field(i).Name)
		fields.Field(i).SetString("value-for-" + fields.Type().Field(i).Name)
	}
	actor := Actor(WithPrincipal(t.Context(), &p))
	snapshot := actor.CredentialSnapshot("workspace", workspaceaccess.Decision{}, time.Now())
	raw, err := json.Marshal(snapshot)
	require.NoError(t, err)
	var stored workspaceaccess.StoredAuthority
	require.NoError(t, json.Unmarshal(raw, &stored))
	require.NotNil(t, stored.Credential)
	for i := range fields.NumField() {
		field := fields.Type().Field(i)
		marker := strconv.Quote(fields.Field(i).String())
		switch field.Name {
		case "Email", "TokenPrefix": // Contact information and display hints never authorize an action.
			require.NotContains(t, string(raw), marker)
		default:
			require.Contains(t, string(raw), marker, "decide whether Principal.%s belongs in stored authority", field.Name)
		}
	}
	require.Equal(t, actor, *stored.Credential)
	require.Equal(t, actor, Actor(WithActor(t.Context(), *stored.Credential)))
	browser := &Principal{UserID: "browser", SessionID: "active"}
	require.True(t, Actor(WithPrincipal(WithPrincipal(t.Context(), &p), browser)).IsBrowserSession())
}
