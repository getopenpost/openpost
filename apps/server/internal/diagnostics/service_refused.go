package diagnostics

import (
	"log/slog"
	"time"
)

// Service is a service OpenPost asks with an account of its own, so a refusal
// concerns everybody on the installation and only its operator can end it.
type Service string

const (
	ServiceAI      Service = "ai"
	ServiceMail    Service = "mail"
	ServiceStorage Service = "storage"
	ServiceBilling Service = "billing"
	ServiceZernio  Service = "zernio"
	ServiceX       Service = "x"
)

// refusedServices says what stopped and what to check, in the log and in the
// maintainer's alert.
var refusedServices = map[Service]struct{ title, action string }{
	ServiceAI: {"The AI provider refused this server's account",
		"Nobody can use AI writing or images until this is fixed. Check the AI key, its credit and spending limits, and that the configured models still exist."},
	ServiceMail: {"The mail service refused this server's account",
		"Sign-in codes, invitations and notification emails are not sent. Check the mail credentials, the sending quota and that the sender address is verified."},
	ServiceStorage: {"The file storage refused this server or cannot be reached",
		"People cannot open or upload media, and posts with media fail. Check the storage address, its credentials and the bucket or folder."},
	ServiceBilling: {"Paddle refused this server, or its billing settings are incomplete",
		"Checkout and plan changes fail. Check the Paddle settings and the permissions of the API key, then replay failed billing jobs."},
	ServiceZernio: {"Zernio refused this server's API key",
		"Accounts connected with that key cannot publish or sync. Check the server's Zernio API key, then connect the accounts again."},
	ServiceX: {"The server's X API credits are used up",
		"Nobody can publish to X, and replies and numbers from X stop. Add credits in the X developer console."},
}

// refusalRepeat is how long one service stays quiet after it was reported.
const refusalRepeat = 15 * time.Minute

// ServiceRefused tells the operator that a service no longer accepts
// OpenPost's own account. Every installation writes it to its log. Only a
// deployment that receives its own reports sends one, because nobody else can
// fix another installation's account.
func (r *Reporter) ServiceRefused(service Service) {
	words, known := refusedServices[service]
	if r == nil || !known {
		return
	}
	now := time.Now()
	if r.now != nil {
		now = r.now()
	}
	r.mu.Lock()
	if last, told := r.refused[service]; told && now.Sub(last) < refusalRepeat {
		r.mu.Unlock()
		return
	}
	if r.refused == nil {
		r.refused = make(map[Service]time.Time)
	}
	r.refused[service] = now
	r.mu.Unlock()
	slog.Error(words.title+". "+words.action, "service", string(service))
	if r.deployment.known() {
		r.Report(Report{Surface: SurfaceBackend, Operation: string(service), ErrorCode: CodeServiceRefused})
	}
}
