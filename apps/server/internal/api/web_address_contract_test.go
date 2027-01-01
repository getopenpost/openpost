package api

import (
	"reflect"
	"regexp"
	"slices"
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
var foreignAddress = regexp.MustCompile(`^(?:(?:.*_)?(?:external_url|post_url|profile_url|permalink|source_url|creator_url|license_url|terms_url|privacy_url)|auth_url|authorization_url|redirect_url|logout_url)$`)

// ordinaryAddresses are properties with such a name that stay plain strings.
var ordinaryAddresses = map[string]string{
	"AccountExportPublication.source_url":              "a person's own words in their own export",
	"AppendProviderApprovalReviewInputBody.source_url": "sent to us, and checked when the review is saved",
	"AuthConfigurationOutputBody.privacy_url":          "set by the operator of the server",
	"AuthConfigurationOutputBody.terms_url":            "set by the operator of the server",
	"CreatePublicationBody.source_url":                 "sent to us",
	"MemeRecipeResponse.template_source_url":           "checked by publicMemeSourceURL",
	"MemeRecipeTemplateSnapshot.source_url":            "checked by publicMemeSourceURL",
	"ProviderCostSummary.pricing_source_url":           "a constant in our price list",
	"PublicationResponse.source_url":                   "what the author typed, returned for editing",
	"PublicationUpdateBody.source_url":                 "sent to us",
	"ResolveCapabilitiesInputBody.source_url":          "sent to us",
	"ScratchpadInput.source_url":                       "sent to us, and returned as a checked type",
	"Template.source_url":                              "checked by publicMemeSourceURL",
	"WebsitePost.source_url":                           "a page the server itself fetched",
}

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
	total, found := 0, map[string]bool{}
	for name := range registry.Map() {
		unchecked, checked := uncheckedAddresses(registry.TypeFromRef("#/components/schemas/" + name))
		unchecked = slices.DeleteFunc(unchecked, func(property string) bool {
			key := name + "." + property
			if _, listed := ordinaryAddresses[key]; listed {
				found[key] = true
				return true
			}
			return false
		})
		assert.Empty(t, unchecked, "%s: use weblink.Link for a link we show and weblink.Target for a page we open", name)
		total += checked
	}
	require.Len(t, found, len(ordinaryAddresses), "remove listed properties that no longer exist")
	require.GreaterOrEqual(t, total, 15)
}
