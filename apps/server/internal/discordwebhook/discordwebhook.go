// Package discordwebhook posts payloads to Discord webhook URLs.
//
// Webhook URLs carry a token, so they never appear in returned errors:
// transport and request-building failures map to fixed messages.
package discordwebhook

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/openpost/backend/internal/netguard"
)

// MaxDrainBytes bounds how much of a webhook response body is discarded
// before the status check. Discord answers are tiny; the bound only keeps a
// misbehaving endpoint from holding the connection open.
const MaxDrainBytes = 4096

// DefaultTimeout matches the 8s timeout every Discord caller used before the
// shared sender existed.
const DefaultTimeout = 8 * time.Second

// NewClient returns a client with the shared Discord webhook timeout for
// callers that hold their own client.
func NewClient() *http.Client {
	return netguard.NewFixedHostClient(DefaultTimeout, netguard.WithNoRedirects())
}

// Send marshals payload as JSON and POSTs it to webhookURL with client's
// timeout. Success is any 2xx status.
func Send(ctx context.Context, client *http.Client, webhookURL string, payload any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("encoding discord webhook payload: %w", err)
	}
	return SendBody(ctx, client, webhookURL, bytes.NewReader(body), "application/json")
}

// SendBody POSTs body to webhookURL for callers whose payload is already
// encoded (multipart uploads, pre-rendered JSON). It performs the same
// bounded drain and status check as Send.
func SendBody(ctx context.Context, client *http.Client, webhookURL string, body io.Reader, contentType string) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, webhookURL, body)
	if err != nil {
		return errors.New("discord webhook URL is invalid")
	}
	response, err := sendRequest(client, request, contentType)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, MaxDrainBytes))
	return nil
}

// WriteMessage posts the first notification and edits that same message on
// subsequent calls. Only a Discord snowflake can become part of the edit URL.
func WriteMessage(ctx context.Context, client *http.Client, webhookURL, id string, body []byte) (string, error) {
	endpoint, err := url.Parse(webhookURL)
	if err != nil {
		return "", errors.New("discord webhook URL is invalid")
	}
	method := http.MethodPost
	query := endpoint.Query()
	if id == "" {
		query.Set("wait", "true")
	} else {
		if !validMessageID(id) {
			return "", errors.New("invalid discord message ID")
		}
		method = http.MethodPatch
		endpoint = endpoint.JoinPath("messages", id)
		query.Del("wait")
	}
	endpoint.RawQuery = query.Encode()
	req, err := http.NewRequestWithContext(ctx, method, endpoint.String(), bytes.NewReader(body))
	if err != nil {
		return "", errors.New("discord webhook URL is invalid")
	}
	resp, err := sendRequest(client, req, "application/json")
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	var message struct {
		ID string `json:"id"`
	}
	if json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&message) != nil || !validMessageID(message.ID) || (id != "" && message.ID != id) {
		return "", errors.New("invalid discord webhook message response")
	}
	return message.ID, nil
}

func validMessageID(id string) bool {
	n, err := strconv.ParseUint(id, 10, 64)
	return err == nil && n > 0
}

func sendRequest(client *http.Client, request *http.Request, contentType string) (*http.Response, error) {
	request.Header.Set("Content-Type", contentType)
	response, err := client.Do(request)
	if err != nil {
		// Transport errors can quote the webhook token. Keep it out of errors.
		return nil, errors.New("discord webhook is unavailable")
	}
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		defer response.Body.Close()
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, MaxDrainBytes))
		return nil, fmt.Errorf("discord webhook returned HTTP %d", response.StatusCode)
	}
	return response, nil
}
