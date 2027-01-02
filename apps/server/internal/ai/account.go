package ai

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/openai/openai-go/v3"
)

// Unavailable is what people read when the provider refused the account this
// server asks with. They can neither see nor change that account.
const Unavailable = "AI help is not working right now. You did nothing wrong. Go on without it, or try again later."

// Account is the account this server asks AI providers with. Every paid client
// goes through it once, at startup.
type Account struct {
	// Meter is nil on a server whose operator pays the provider directly.
	Meter Meter
	// Refused hears that a provider no longer accepts the account.
	Refused func()
}

func (a Account) hold(ctx context.Context, estimate int64) (func(int64), error) {
	if a.Meter == nil {
		return func(int64) {}, nil
	}
	return a.Meter.Hold(ctx, estimate)
}

func (a Account) watch(err error) {
	if a.Refused != nil && RefusesAccount(err) {
		a.Refused()
	}
}

// spentCodes are answers about money that come with a status that otherwise
// means something temporary or something about one request.
// https://developers.openai.com/api/docs/guides/error-codes
var spentCodes = []string{
	"insufficient_quota", "credit_balance_exhausted", "billing_hard_limit_reached",
	"organization_spend_limit_exceeded", "project_spend_limit_exceeded",
	"api_key_spend_limit_exceeded", "organization_usage_limit_exceeded",
}

const (
	openRouterName = "OpenRouter"
	// openRouterBusyBudget is a 402 that passes once running requests finish.
	openRouterBusyBudget = "openrouter_in_flight_budget"
)

// RefusesAccount reports an answer about the account or the configured model,
// not about one request: every other request will be refused as well.
func RefusesAccount(err error) bool {
	var answer *ProviderError
	if !errors.As(err, &answer) {
		return false
	}
	switch answer.StatusCode {
	case http.StatusUnauthorized, http.StatusNotFound:
		return true
	case http.StatusPaymentRequired:
		return answer.Code != openRouterBusyBudget
	case http.StatusForbidden:
		return !DeclinesContent(err)
	}
	return slices.Contains(spentCodes, answer.Code)
}

// DeclinesContent reports that OpenRouter's moderation stopped a prompt. It
// uses 403 for that and for a spent limit, and names the limit only then.
// https://openrouter.ai/docs/api-reference/errors
func DeclinesContent(err error) bool {
	var answer *ProviderError
	return errors.As(err, &answer) && answer.StatusCode == http.StatusForbidden &&
		answer.Provider == openRouterName && answer.Code == ""
}

// quotaCode keeps the one word that tells a used-up quota from a busy service.
func quotaCode(failure *openai.Error) string {
	for _, code := range []string{failure.Code, failure.Type} {
		if slices.Contains(spentCodes, code) {
			return code
		}
	}
	var answer struct {
		Metadata struct {
			LimitSource string `json:"limit_source"`
		} `json:"metadata"`
	}
	_ = json.Unmarshal([]byte(failure.RawJSON()), &answer)
	if source := answer.Metadata.LimitSource; strings.HasPrefix(source, "openrouter_") && len(source) <= 64 {
		return source
	}
	return ""
}

// imageRefusal is an image request the provider turned down. Body is the start
// of its answer.
func imageRefusal(provider string, status int, body []byte) error {
	var answer struct {
		Error struct{ Code, Type string } `json:"error"`
	}
	_ = json.Unmarshal(body, &answer)
	refusal := &ProviderError{Provider: provider, StatusCode: status}
	for _, code := range []string{answer.Error.Code, answer.Error.Type} {
		if slices.Contains(spentCodes, code) {
			refusal.Code = code
			break
		}
	}
	return errors.Join(ErrImageRejected, refusal)
}
