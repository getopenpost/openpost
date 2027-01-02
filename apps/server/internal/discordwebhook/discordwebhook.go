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
	"log/slog"
	"net/http"
	"net/url"
	"strconv"
	"sync"
	"sync/atomic"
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

// Delivery belongs to one configured webhook. Serialize writes so that a
// refusal or a cooldown applies to the very next caller. Health reads never
// wait for the network.
type Delivery struct {
	mu    sync.Mutex
	state atomic.Pointer[outage]
	// OnFailure runs once per outage, outside the delivery lock.
	OnFailure func(status string)
}

const (
	Rejected = "rejected"
	Retrying = "retrying"
)

type outage struct {
	status  string
	delay   time.Duration
	retryAt time.Time
	err     error
}

// Status is empty until a write fails and clears on recovery.
func (d *Delivery) Status() string {
	if o := d.state.Load(); o != nil {
		return o.status
	}
	return ""
}

func (d *Delivery) Available() bool {
	o := d.state.Load()
	return o == nil || o.status == Retrying && !time.Now().Before(o.retryAt)
}

type refusal struct {
	status     int
	code       int
	retryAfter time.Duration
}

func (r *refusal) Error() string { return fmt.Sprintf("discord webhook returned HTTP %d", r.status) }

// Jobs already back off between attempts. Only in-memory alerts need a
// separate retry schedule. Every caller respects Discord's own cooldown.
func (d *Delivery) deliver(ctx context.Context, backoff time.Duration, write func() error) error {
	d.mu.Lock()
	previous := d.state.Load()
	if !d.Available() {
		d.mu.Unlock()
		return previous.err
	}
	if err := ctx.Err(); err != nil {
		d.mu.Unlock()
		return err
	}
	err := write()
	if ctx.Err() != nil && errors.Is(err, context.Canceled) {
		d.mu.Unlock()
		return err
	}
	o := nextOutage(previous, err, backoff)
	d.state.Store(o)
	d.mu.Unlock()
	if o == nil {
		return err
	}
	if o.status == Rejected {
		slog.Error("discord_webhook_rejected", "error", err)
	} else {
		slog.Warn("discord_webhook_unavailable", "error", err, "retry_at", o.retryAt)
	}
	if previous == nil && d.OnFailure != nil {
		d.OnFailure(o.status)
	}
	return err
}

func nextOutage(previous *outage, err error, backoff time.Duration) *outage {
	if err == nil {
		return nil
	}
	o := &outage{err: err, status: Retrying, delay: backoff}
	if previous != nil && backoff > 0 {
		o.delay = min(2*previous.delay, 30*time.Minute)
	}
	var r *refusal
	if errors.As(err, &r) {
		switch r.status {
		case http.StatusNotFound, http.StatusUnauthorized, http.StatusForbidden:
			o.status = Rejected
		case http.StatusTooManyRequests:
			o.delay = max(o.delay, r.retryAfter, time.Minute)
		}
	}
	if o.status == Retrying && o.delay == 0 {
		return nil
	}
	o.retryAt = time.Now().Add(o.delay)
	return o
}

// Send marshals payload as JSON and POSTs it to webhookURL with client's
// timeout. Success is any 2xx status.
func (d *Delivery) Send(ctx context.Context, client *http.Client, webhookURL string, payload any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("encoding discord webhook payload: %w", err)
	}
	return d.SendBody(ctx, client, webhookURL, bytes.NewReader(body), "application/json")
}

// SendBody POSTs body to webhookURL for callers whose payload is already
// encoded (multipart uploads, pre-rendered JSON). It performs the same
// bounded drain and status check as Send.
func (d *Delivery) SendBody(ctx context.Context, client *http.Client, webhookURL string, body io.Reader, contentType string) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, webhookURL, body)
	if err != nil {
		return errors.New("discord webhook URL is invalid")
	}
	return d.deliver(ctx, 0, func() error {
		response, err := sendRequest(client, request, contentType)
		if err != nil {
			return err
		}
		defer response.Body.Close()
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, MaxDrainBytes))
		return nil
	})
}

// WriteMessage posts the first notification and edits that same message on
// subsequent calls. Only a Discord snowflake can become part of the edit URL.
func (d *Delivery) WriteMessage(ctx context.Context, client *http.Client, webhookURL, id string, render func(create bool) ([]byte, error)) (string, error) {
	var messageID string
	err := d.deliver(ctx, time.Minute, func() error {
		var err error
		messageID, err = writeMessage(ctx, client, webhookURL, id, render)
		var r *refusal
		// 10015 names the webhook itself. A bare 404 on an edit can
		// also mean a deleted message, so confirm with one create.
		if id != "" && errors.As(err, &r) && r.status == http.StatusNotFound && r.code != 10015 {
			messageID, err = writeMessage(ctx, client, webhookURL, "", render)
		}
		return err
	})
	return messageID, err
}

func writeMessage(ctx context.Context, client *http.Client, webhookURL, id string, render func(bool) ([]byte, error)) (string, error) {
	body, err := render(id == "")
	if err != nil {
		return "", err
	}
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
		if errors.Is(err, context.Canceled) {
			return nil, context.Canceled
		}
		// Transport errors can quote the webhook token. Keep it out of errors.
		return nil, errors.New("discord webhook is unavailable")
	}
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		defer response.Body.Close()
		var details struct {
			Code       int     `json:"code"`
			RetryAfter float64 `json:"retry_after"`
		}
		_ = json.NewDecoder(io.LimitReader(response.Body, MaxDrainBytes)).Decode(&details)
		seconds, _ := strconv.ParseFloat(response.Header.Get("Retry-After"), 64)
		return nil, &refusal{status: response.StatusCode, code: details.Code, retryAfter: time.Duration(max(seconds, details.RetryAfter) * float64(time.Second))}
	}
	return response, nil
}
