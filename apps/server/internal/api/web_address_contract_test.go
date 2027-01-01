package api

import (
	"reflect"
	"regexp"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/weblink"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// foreignAddress matches the property names we give to an address that a network
// or another service chose, and to one the browser is sent to.
var foreignAddress = regexp.MustCompile(`^(?:(?:.*_)?(?:external_url|post_url|profile_url|permalink)|auth_url|authorization_url|redirect_url|logout_url)$`)

var checkedAddressTypes = map[reflect.Type]bool{
	reflect.TypeFor[weblink.Link]():   true,
	reflect.TypeFor[weblink.Target](): true,
}

// uncheckedAddresses lists properties with such a name and an ordinary type.
func uncheckedAddresses(t reflect.Type) (unchecked []string, checked int) {
	for t.Kind() == reflect.Pointer || t.Kind() == reflect.Slice || t.Kind() == reflect.Map {
		t = t.Elem()
	}
	if t.Kind() != reflect.Struct {
		return nil, 0
	}
	for field := range t.Fields() {
		name, _, _ := strings.Cut(field.Tag.Get("json"), ",")
		kind := field.Type
		for kind.Kind() == reflect.Pointer || kind.Kind() == reflect.Slice {
			kind = kind.Elem()
		}
		switch {
		case foreignAddress.MatchString(name) && checkedAddressTypes[kind]:
			checked++
		case foreignAddress.MatchString(name):
			unchecked = append(unchecked, name)
		case field.Anonymous || kind.Name() == "":
			// Named types have a schema of their own.
			inner, count := uncheckedAddresses(field.Type)
			unchecked, checked = append(unchecked, inner...), checked+count
		}
	}
	return unchecked, checked
}

func TestAddressesOthersChooseHaveACheckedType(t *testing.T) {
	e := echo.New()
	humaAPI := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), OpenAPIConfig("1.0.0"))
	RegisterHumaRoutes(humaAPI, RouteDeps{PublicProfilesEnabled: true, Edition: config.EditionSelfHost})

	registry := humaAPI.OpenAPI().Components.Schemas
	total := 0
	for name := range registry.Map() {
		unchecked, checked := uncheckedAddresses(registry.TypeFromRef("#/components/schemas/" + name))
		assert.Empty(t, unchecked, "%s: use weblink.Link for a link we show and weblink.Target for a page we open", name)
		total += checked
	}
	require.GreaterOrEqual(t, total, 15)
}
