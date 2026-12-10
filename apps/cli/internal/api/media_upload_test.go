package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"testing"
	"time"
)

type fakeMultipart struct {
	mu         sync.Mutex
	parts      map[int][]byte
	storageHdr map[int]http.Header
	puts       map[int]int
	signed     [][]int
	order      []string
	failFirst  map[int]int // part -> status to return on first PUT
	failAlways int         // status for every PUT of part 2 when non-zero
	onPut      func(part int)
	// pending is how many complete calls answer 202 before the result.
	pending        int
	completeBodies []map[string]any
	onPending      func()
	storage        *httptest.Server
	api            *httptest.Server
}

func newFakeMultipart(t *testing.T) *fakeMultipart {
	t.Helper()
	f := &fakeMultipart{
		parts: map[int][]byte{}, storageHdr: map[int]http.Header{},
		puts: map[int]int{}, failFirst: map[int]int{},
	}
	f.storage = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n, _ := strconv.Atoi(r.URL.Query().Get("n"))
		if r.ContentLength < 0 {
			t.Errorf("part %d has no content length", n)
		}
		body, _ := io.ReadAll(r.Body)
		f.mu.Lock()
		f.puts[n]++
		attempt := f.puts[n]
		f.storageHdr[n] = r.Header.Clone()
		status := 0
		if st, ok := f.failFirst[n]; ok && attempt == 1 {
			status = st
		}
		if f.failAlways != 0 && n == 2 {
			status = f.failAlways
		}
		onPut := f.onPut
		f.mu.Unlock()
		if onPut != nil {
			onPut(n)
		}
		if status != 0 {
			w.WriteHeader(status)
			return
		}
		f.mu.Lock()
		f.parts[n] = body
		f.mu.Unlock()
	}))
	t.Cleanup(f.storage.Close)
	f.api = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/media/upload-session":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			if body["accept_multipart"] != true {
				t.Errorf("accept_multipart = %v, want true", body["accept_multipart"])
			}
			_, _ = fmt.Fprint(w, `{"media_id":"m1","deduped":false,"complete_url":"/api/v1/media/upload-session/s/complete","upload":{"mode":"multipart","method":"POST","url":"/api/v1/media/upload-session/s/parts","multipart":{"part_size":4,"part_count":3,"parts_url":"/api/v1/media/upload-session/s/parts","abort_url":"/api/v1/media/upload-session/s/abort","max_parts_per_request":2}}}`)
		case "/api/v1/media/upload-session/s/parts":
			var body struct {
				WorkspaceID string `json:"workspace_id"`
				PartNumbers []int  `json:"part_numbers"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if len(body.PartNumbers) > 2 || body.WorkspaceID != "ws" {
				t.Errorf("bad sign request %+v", body)
			}
			f.mu.Lock()
			f.signed = append(f.signed, body.PartNumbers)
			f.mu.Unlock()
			type part struct {
				PartNumber int               `json:"part_number"`
				Method     string            `json:"method"`
				URL        string            `json:"url"`
				Headers    map[string]string `json:"headers"`
			}
			out := make([]part, 0, len(body.PartNumbers))
			for _, n := range body.PartNumbers {
				out = append(out, part{n, "PUT", f.storage.URL + "/put?n=" + strconv.Itoa(n), map[string]string{"X-Signed": "yes"}})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"parts": out})
		case "/api/v1/media/upload-session/s/abort":
			f.mu.Lock()
			f.order = append(f.order, "abort")
			f.mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		case "/api/v1/media/upload-session/s/complete":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			f.mu.Lock()
			f.completeBodies = append(f.completeBodies, body)
			if f.pending > 0 {
				f.pending--
				onPending := f.onPending
				f.mu.Unlock()
				if onPending != nil {
					onPending()
				}
				w.Header().Set("Retry-After", "2")
				w.WriteHeader(http.StatusAccepted)
				_, _ = fmt.Fprint(w, `{"id":"m1","processing_status":"verifying"}`)
				return
			}
			f.order = append(f.order, fmt.Sprintf("complete after %d parts", len(f.parts)))
			f.mu.Unlock()
			_, _ = fmt.Fprint(w, `{"id":"m1","mime_type":"text/plain","url":"/media/m1","size":10}`)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	}))
	t.Cleanup(f.api.Close)
	return f
}

func writeTemp(t *testing.T) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "a.txt")
	if err := os.WriteFile(p, []byte("0123456789"), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestUploadMediaMultipart(t *testing.T) {
	multipartBackoff = time.Millisecond
	f := newFakeMultipart(t)
	f.failFirst[1] = http.StatusServiceUnavailable
	f.failFirst[2] = http.StatusForbidden
	c := New(f.api.URL, "tok")
	var last int64
	var mu sync.Mutex
	c.UploadProgress = func(sent, total int64) {
		mu.Lock()
		defer mu.Unlock()
		if total != 10 {
			t.Errorf("total = %d", total)
		}
		last = max(last, sent)
	}
	m, err := c.UploadMedia(context.Background(), "ws", writeTemp(t), "")
	if err != nil {
		t.Fatal(err)
	}
	if m.ID != "m1" {
		t.Fatalf("id = %q", m.ID)
	}
	want := map[int]string{1: "0123", 2: "4567", 3: "89"}
	for n, w := range want {
		if got := string(f.parts[n]); got != w {
			t.Errorf("part %d = %q, want %q", n, got, w)
		}
	}
	for n, h := range f.storageHdr {
		if h.Get("Authorization") != "" {
			t.Errorf("part %d PUT carried Authorization", n)
		}
		if h.Get("X-Signed") != "yes" {
			t.Errorf("part %d missing signed header", n)
		}
	}
	if f.puts[1] != 2 {
		t.Errorf("part 1 PUTs = %d, want 2 (503 retried)", f.puts[1])
	}
	if f.puts[2] != 2 {
		t.Errorf("part 2 PUTs = %d, want 2 (403 then retry)", f.puts[2])
	}
	resigned := false
	for _, s := range f.signed {
		if len(s) == 1 && s[0] == 2 {
			resigned = true
		}
	}
	if !resigned {
		t.Errorf("part 2 was not re-signed: %v", f.signed)
	}
	if len(f.order) != 1 || f.order[0] != "complete after 3 parts" {
		t.Errorf("order = %v", f.order)
	}
	if last != 10 {
		t.Errorf("progress = %d, want 10", last)
	}
}

func TestUploadMediaMultipartFatalAborts(t *testing.T) {
	multipartBackoff = time.Millisecond
	f := newFakeMultipart(t)
	f.failAlways = http.StatusBadRequest
	c := New(f.api.URL, "tok")
	_, err := c.UploadMedia(context.Background(), "ws", writeTemp(t), "")
	if err == nil {
		t.Fatal("expected error")
	}
	if f.puts[2] != 1 {
		t.Errorf("400 PUTs = %d, want 1 (not retried)", f.puts[2])
	}
	if len(f.order) != 1 || f.order[0] != "abort" {
		t.Errorf("order = %v, want [abort]", f.order)
	}
}

func TestUploadMediaMultipartCancelAborts(t *testing.T) {
	multipartBackoff = time.Millisecond
	f := newFakeMultipart(t)
	ctx, cancel := context.WithCancel(context.Background())
	f.onPut = func(int) { cancel() }
	c := New(f.api.URL, "tok")
	_, err := c.UploadMedia(ctx, "ws", writeTemp(t), "")
	if err == nil {
		t.Fatal("expected error")
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.order) != 1 || f.order[0] != "abort" {
		t.Errorf("order = %v, want [abort]", f.order)
	}
}

func TestUploadMediaCompletesAfterPendingVerification(t *testing.T) {
	multipartBackoff = time.Millisecond
	completePendingMaxDelay = time.Millisecond
	f := newFakeMultipart(t)
	f.pending = 2
	c := New(f.api.URL, "tok")
	media, err := c.UploadMedia(context.Background(), "ws", writeTemp(t), "")
	if err != nil {
		t.Fatal(err)
	}
	if media.ID != "m1" || media.Size != 10 {
		t.Errorf("media = %+v, want the final result", media)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.completeBodies) != 3 {
		t.Fatalf("complete calls = %d, want 3", len(f.completeBodies))
	}
	for _, body := range f.completeBodies {
		if body["accept_pending"] != true || body["workspace_id"] != "ws" {
			t.Errorf("complete body = %v, want accept_pending for ws", body)
		}
	}
}

func TestUploadMediaStopsWaitingForVerificationOnCancel(t *testing.T) {
	multipartBackoff = time.Millisecond
	completePendingMaxDelay = time.Hour
	f := newFakeMultipart(t)
	f.pending = 5
	ctx, cancel := context.WithCancel(context.Background())
	f.onPending = cancel
	c := New(f.api.URL, "tok")
	_, err := c.UploadMedia(ctx, "ws", writeTemp(t), "")
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("err = %v, want context.Canceled", err)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.completeBodies) != 1 {
		t.Errorf("complete calls = %d, want 1", len(f.completeBodies))
	}
}
