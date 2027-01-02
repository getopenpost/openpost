package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/queue"
	"github.com/openpost/backend/internal/services/crossposts"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/dataretention"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/providerreadiness"
	publicationservice "github.com/openpost/backend/internal/services/publications"
	"github.com/openpost/backend/internal/services/publisher"
	"github.com/openpost/backend/internal/services/tokenmanager"
	"github.com/openpost/backend/internal/services/usage"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/testdb"
	"github.com/openpost/backend/internal/weblink"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
	"golang.org/x/sync/errgroup"
)

// copyNetwork is one social network. What OpenPost publishes there appears in
// its list of posts, exactly like a post its owner made by hand.
type copyNetwork struct {
	platform.Adapter
	name string

	mu        sync.Mutex
	metered   bool
	tells     platform.AuthoredPostSupport
	posts     []platform.AuthoredPost
	readErr   error
	lists     int
	threads   int
	published []string
	replies   int
	// hold keeps OpenPost waiting for the answer to a post that is already live.
	hold chan struct{}
	// lost is what OpenPost gets instead of the answer to a post.
	lost error
	// during runs while OpenPost waits for a list.
	during func()
}

func (n *copyNetwork) AuthoredPostSupport() platform.AuthoredPostSupport {
	n.mu.Lock()
	defer n.mu.Unlock()
	support := n.tells
	support.Supported, support.MinInterval, support.ThreadQuiet, support.Metered = true, time.Minute, 2*time.Minute, n.metered
	return support
}

func (n *copyNetwork) ListAuthoredPosts(_ context.Context, token string, input platform.AuthoredPostRequest) (platform.AuthoredPostPage, error) {
	if n.during != nil {
		n.during()
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	n.lists++
	if token != "provider-token" {
		return platform.AuthoredPostPage{}, errors.New("unexpected credential")
	}
	if n.readErr != nil {
		return platform.AuthoredPostPage{}, n.readErr
	}
	// It always returns everything, so the same post is seen many times.
	page := platform.AuthoredPostPage{Next: "everything"}
	for _, post := range n.posts {
		if input.Position != "" || !post.CreatedAt.Before(input.Since.Add(-time.Hour)) {
			// A list may know less than the post itself.
			page.Posts = append(page.Posts, platform.AuthoredPost{ID: post.ID, RootID: post.RootID, Kind: post.Kind, CreatedAt: post.CreatedAt, Text: post.Text, URL: post.URL})
		}
	}
	page.BilledPosts = len(page.Posts)
	return page, nil
}

func (n *copyNetwork) ReadAuthoredThread(_ context.Context, _ string, _ platform.AuthoredPostRequest, postID string) (platform.AuthoredPostPage, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.threads++
	if n.readErr != nil {
		return platform.AuthoredPostPage{}, n.readErr
	}
	page := platform.AuthoredPostPage{}
	for _, post := range n.posts {
		if post.ID == postID || post.RootID == postID {
			page.Posts = append(page.Posts, post)
		}
	}
	if len(page.Posts) == 0 || page.Posts[0].ID != postID {
		return platform.AuthoredPostPage{}, platform.ErrAuthoredPostGone
	}
	page.BilledPosts = len(page.Posts)
	return page, nil
}

func (n *copyNetwork) UploadMedia(context.Context, string, string, string, io.Reader) (string, error) {
	return "uploaded", nil
}

func (n *copyNetwork) Publish(_ context.Context, _, _ string, req *platform.PublishRequest) (platform.PublishResult, error) {
	if err := req.BeginWrite(platform.PublishResult{RetrySafety: platform.PublishRetryNever}); err != nil {
		return platform.PublishResult{}, err
	}
	n.mu.Lock()
	id := fmt.Sprintf("%s-out-%d", n.name, len(n.published)+1)
	if n.name == "bluesky" {
		id = "at://did:plc:owner/app.bsky.feed.post/" + id
	}
	n.published = append(n.published, req.Content)
	post := platform.AuthoredPost{ID: id, Kind: platform.AuthoredOriginal, Audience: platform.AuthoredPublic, CreatedAt: time.Now().UTC(), Text: req.Content}
	if req.ReplyToID != "" {
		n.replies++
		post.Kind, post.RootID = platform.AuthoredSelfReply, req.ReplyToID
	}
	n.posts = append(n.posts, post)
	hold, lost := n.hold, n.lost
	n.mu.Unlock()
	if lost != nil {
		return platform.PublishResult{RetrySafety: platform.PublishRetryNever}, lost
	}
	if hold != nil {
		<-hold
	}
	result := platform.AcceptedPublishResult(id)
	result.ExternalURL = weblink.Link("https://" + n.name + ".example/" + fmt.Sprint(len(n.published)))
	return result, req.Checkpoint(result)
}

func (n *copyNetwork) live() []string {
	n.mu.Lock()
	defer n.mu.Unlock()
	return slices.Clone(n.published)
}

func (n *copyNetwork) change(edit func(*copyNetwork)) {
	n.mu.Lock()
	defer n.mu.Unlock()
	edit(n)
}

// copyWorld is the whole path of a copied post: the API, the service, the
// owner of publications, the queue and the publishing worker over one
// database. Only the networks and the clock are test doubles.
type copyWorld struct {
	t        *testing.T
	db       *bun.DB
	networks map[string]*copyNetwork
	service  *crossposts.Service
	posts    crossposts.Posts
	media    *MediaHandler
	costs    *usage.Service
	echo     *echo.Echo
	offset   time.Duration
	made     int

	encryptor *crypto.TokenEncryptor
}

const copyServer = "https://social.example"

func newCopyWorld(t *testing.T, platforms ...string) *copyWorld {
	t.Helper()
	db := testdb.New(t)
	w := &copyWorld{t: t, db: db, networks: map[string]*copyNetwork{}}
	w.encryptor = crypto.NewTokenEncryptor("copy-test-key")
	insert := func(row any) {
		t.Helper()
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	encryptor := w.encryptor
	insert(&models.Organization{ID: "organization-1", Name: "Studio"})
	insert(&models.Workspace{ID: "workspace-1", OrganizationID: "organization-1", Name: "Studio"})
	seedHandlerUsers(t, db, "user-1", "user-2")
	insert(&models.WorkspaceMember{WorkspaceID: "workspace-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin})
	insert(&models.WorkspaceMember{WorkspaceID: "workspace-1", UserID: "user-2", Role: models.WorkspaceRoleAdmin})
	tokens := tokenmanager.NewTokenManager(db, encryptor)
	var registry *platform.Registry
	for _, name := range platforms {
		account := models.SocialAccount{ID: name, WorkspaceID: "workspace-1", Platform: name, Slug: name, AccountID: "owner", AccountUsername: "owner", AccessTokenEnc: []byte("later"), GrantedScopes: "w_member_social threads_basic threads_content_publish", IsActive: true}
		network := &copyNetwork{name: name}
		switch name {
		case "mastodon":
			account.InstanceURL = copyServer
			network.Adapter = platform.NewMastodonAdapter("client", "secret", "https://app.example/callback", copyServer)
		case "bluesky":
			network.Adapter = platform.NewBlueskyAdapter("https://bsky.example")
		case "linkedin":
			network.Adapter = platform.NewLinkedInAdapter("client", "secret", "https://app.example/callback", false)
		case "threads":
			network.Adapter = platform.NewThreadsAdapter("client", "secret", "https://app.example/callback")
		case "x":
			network.Adapter, network.metered = platform.NewXAdapter("client", "secret", "https://app.example/callback"), true
		default:
			t.Fatalf("no test network for %s", name)
		}
		insert(&account)
		w.networks[name] = network
		platformtest.Add(&registry, platform.AccountProviderKey(account.Platform, account.InstanceURL, account.CapabilityState), network)
	}
	tokens.Adapters = registry

	handler := newReadyPublicationHandler(t, db, testAuthenticator{})
	apps := make([]platform.AppConfig, 0, len(platforms))
	for _, name := range platforms {
		app := platform.AppConfig{Provider: name, ClientID: "client"}
		if name == "mastodon" {
			app.InstanceURL = copyServer
		}
		apps = append(apps, app)
	}
	readiness := oauthConnectionReadiness(t, &oauthReadinessLedger{control: providerreadiness.RuntimeControlStateEnabled}, apps...)
	handler.SetProviderReadiness(readiness)
	w.signIn()
	storage := mediastore.NewLocalStorage(t.TempDir(), "https://media.example")
	handler.SetTextCardStorage(storage)
	w.media = NewMediaHandler(db, storage, nil, testAuthenticator{}, nil)

	notices := notifications.NewService(db, notifications.Options{PublicURL: "https://app.example"})
	w.costs = usage.NewService(db)
	w.service = crossposts.NewService(crossposts.Config{
		DB: db, Adapters: registry, Tokens: tokens, Costs: w.costs, Notifications: notices, Now: w.now,
	})
	w.posts = NewCrosspostPosts(handler, w.media)
	w.service.SetPosts(w.posts)

	w.echo = echo.New()
	api := humaecho.NewV4WithGroup(w.echo, w.echo.Group("/api/v1"), huma.DefaultConfig("Copies", "1.0.0"))
	handler.RegisterRoutes(api)
	NewCrosspostHandler(db, w.service, testAuthenticator{}).RegisterRoutes(api)

	publish := publisher.NewService(db, tokens)
	publish.Adapters = registry
	publish.SetStorage(storage)
	publish.SetMediaStateEncryptor(encryptor)
	publish.SetProviderReadiness(readiness)
	publish.SetUsage(w.costs)
	worker := queue.NewWorker(db, "copy-publish", 10*time.Millisecond, queue.Services{Publisher: publish, Tokens: tokens})
	worker.SetLane(jobregistry.LanePublish)
	go worker.Start(t.Context())
	t.Cleanup(func() {
		worker.Quiesce()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		require.NoError(t, worker.Wait(ctx))
	})
	t.Cleanup(func() {
		if t.Failed() {
			history, _ := w.service.Items(context.Background(), "workspace-1", workspaceaccess.ActorFacts{UserID: "user-1"}, crossposts.ItemFilter{})
			t.Logf("history: %+v", history.Items)
		}
	})
	return w
}

// signIn gives every account a working sign-in at its network.
func (w *copyWorld) signIn() {
	w.t.Helper()
	ensurePermissiveProviderReadinessFixture(w.t, w.db)
	token, err := w.encryptor.Encrypt("provider-token")
	require.NoError(w.t, err)
	_, err = w.db.NewUpdate().Model((*models.OAuthGrant)(nil)).Set("access_token_encrypted = ?", token).Where("TRUE").Exec(w.t.Context())
	require.NoError(w.t, err)
}

func (w *copyWorld) now() time.Time { return time.Now().UTC().Add(w.offset) }

func (w *copyWorld) request(method, path, body string) *httptest.ResponseRecorder {
	w.t.Helper()
	req := httptest.NewRequestWithContext(w.t.Context(), method, "/api/v1"+path, bytes.NewBufferString(body))
	req.Header.Set("Authorization", "Bearer web-token")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	w.echo.ServeHTTP(rec, req)
	return rec
}

func (w *copyWorld) ask(method, path, body string, answer any) {
	w.t.Helper()
	rec := w.request(method, path, body)
	require.Less(w.t, rec.Code, http.StatusMultipleChoices, rec.Body.String())
	if answer != nil {
		require.NoError(w.t, json.Unmarshal(rec.Body.Bytes(), answer))
	}
}

func (w *copyWorld) rule(edit func(*crossposts.CrosspostRuleInput), origin string, destinations ...string) crossposts.CrosspostRule {
	w.t.Helper()
	input := crossposts.CrosspostRuleInput{OriginAccountID: origin, DestinationAccountIDs: destinations, Enabled: true}
	if edit != nil {
		edit(&input)
	}
	body, err := json.Marshal(input)
	require.NoError(w.t, err)
	var rule crossposts.CrosspostRule
	w.ask(http.MethodPost, "/crosspost-rules", strings.Replace(string(body), "{", `{"workspace_id":"workspace-1",`, 1), &rule)
	return rule
}

// save changes a stored rule through the API.
func (w *copyWorld) save(rule crossposts.CrosspostRule, edit func(*crossposts.CrosspostRuleInput)) crossposts.CrosspostRule {
	w.t.Helper()
	input := crossposts.CrosspostRuleInput{
		OriginAccountID: rule.OriginAccountID, DestinationAccountIDs: rule.DestinationAccountIDs, Enabled: rule.Enabled,
		AskFirst: rule.AskFirst, DelayMinutes: rule.DelayMinutes, OnlyTag: rule.OnlyTag, SkipPhrase: rule.SkipPhrase,
	}
	edit(&input)
	body, err := json.Marshal(input)
	require.NoError(w.t, err)
	var saved crossposts.CrosspostRule
	w.ask(http.MethodPut, "/crosspost-rules/"+rule.ID, strings.Replace(string(body), "{", fmt.Sprintf(`{"workspace_id":"workspace-1","expected_revision":%d,`, rule.Revision), 1), &saved)
	return saved
}

func (w *copyWorld) readRule() crossposts.CrosspostRule {
	w.t.Helper()
	var settings crossposts.CrosspostSettings
	w.ask(http.MethodGet, "/crosspost-rules?workspace_id=workspace-1", "", &settings)
	require.Len(w.t, settings.Rules, 1)
	return settings.Rules[0]
}

func (w *copyWorld) items() []crossposts.CrosspostItem {
	w.t.Helper()
	var page crossposts.CrosspostItemPage
	w.ask(http.MethodGet, "/crosspost-items?workspace_id=workspace-1", "", &page)
	return page.Items
}

func (w *copyWorld) item() crossposts.CrosspostItem {
	w.t.Helper()
	items := w.items()
	require.Len(w.t, items, 1)
	return items[0]
}

// write makes a post on the network itself, the way its owner does.
func (w *copyWorld) write(name, text string, edits ...func(*platform.AuthoredPost)) platform.AuthoredPost {
	w.t.Helper()
	w.made++
	post := platform.AuthoredPost{
		ID: fmt.Sprintf("%s-%d", name, w.made), Kind: platform.AuthoredOriginal, Audience: platform.AuthoredPublic,
		CreatedAt: w.now(), Text: text, URL: weblink.Link(fmt.Sprintf("https://%s.example/%d", name, w.made)),
	}
	if name == "bluesky" {
		post.ID = "at://did:plc:owner/app.bsky.feed.post/" + post.ID
	}
	for _, edit := range edits {
		edit(&post)
	}
	w.networks[name].change(func(n *copyNetwork) { n.posts = append(n.posts, post) })
	return post
}

func (w *copyWorld) reply(name string, root platform.AuthoredPost, text string, edits ...func(*platform.AuthoredPost)) {
	w.t.Helper()
	w.write(name, text, append([]func(*platform.AuthoredPost){func(post *platform.AuthoredPost) {
		post.Kind, post.RootID, post.ParentID = platform.AuthoredSelfReply, root.ID, root.ID
	}}, edits...)...)
}

func (w *copyWorld) pass(d time.Duration) { w.offset += d }

// cycle is a few minutes of both jobs, until nothing is on its way out.
func (w *copyWorld) cycle() {
	w.t.Helper()
	for range 2 {
		w.pass(4 * time.Minute)
		require.NoError(w.t, w.service.Sweep(w.t.Context()))
		require.NoError(w.t, w.service.CopyDue(w.t.Context()))
	}
	w.settle()
}

func (w *copyWorld) settle() {
	w.t.Helper()
	require.Eventually(w.t, func() bool {
		open, err := w.db.NewSelect().Model((*models.Job)(nil)).Where("type = ? AND status IN ('pending', 'processing')", jobregistry.TypePublishPublication).Exists(w.t.Context())
		return err == nil && !open
	}, 20*time.Second, 10*time.Millisecond)
}

func (w *copyWorld) count(table string) int {
	w.t.Helper()
	count, err := w.db.NewSelect().Table(table).Count(w.t.Context())
	require.NoError(w.t, err)
	return int(count)
}

func reasons(item crossposts.CrosspostItem) map[string]string {
	result := map[string]string{}
	for _, destination := range item.Destinations {
		result[destination.AccountID] = destination.State + ": " + destination.Reason
	}
	return result
}

func TestANewPostBecomesOneLiveCopyPerAccount(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky", "linkedin")
	w.write("mastodon", "An older post nobody asked to copy")
	w.pass(time.Minute)
	w.rule(nil, "mastodon", "bluesky", "linkedin")
	w.write("mastodon", "We shipped dark mode today")

	for range 5 { // ten looks at the same list
		w.cycle()
	}

	require.Equal(t, []string{"We shipped dark mode today"}, w.networks["bluesky"].live())
	require.Equal(t, []string{"We shipped dark mode today"}, w.networks["linkedin"].live())
	require.Empty(t, w.networks["mastodon"].live())
	require.Equal(t, 1, w.count("publications"), "one post carries both copies")
	item := w.item()
	require.Equal(t, "copied", item.State)
	require.Empty(t, item.Reason)
	require.Len(t, item.Destinations, 2)
	for _, destination := range item.Destinations {
		require.Equal(t, "copied", destination.State)
		require.NotEmpty(t, destination.URL)
	}
	var post PublicationResponse
	w.ask(http.MethodGet, "/publications/"+item.Destinations[0].PublicationID, "", &post)
	require.Equal(t, models.PublicationStatusPublished, post.Status)
	require.NotNil(t, post.CopiedFrom)
	require.Equal(t, "mastodon", post.CopiedFrom.Platform)
	require.Equal(t, "mastodon", post.CopiedFrom.AccountID)
	require.EqualValues(t, "https://mastodon.example/2", post.CopiedFrom.URL)
}

func TestTwoAccountsThatCopyEachOtherDoNotEcho(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	w.rule(nil, "mastodon", "bluesky")
	w.rule(nil, "bluesky", "mastodon")
	w.write("mastodon", "Written on Mastodon by hand")
	w.write("bluesky", "Written on Bluesky by hand")
	for range 4 {
		w.cycle()
	}
	require.Equal(t, []string{"Written on Mastodon by hand"}, w.networks["bluesky"].live())
	require.Equal(t, []string{"Written on Bluesky by hand"}, w.networks["mastodon"].live())
	require.Len(t, w.items(), 2)
}

// A worker can stop after any step. The next one continues without a second copy.
func TestACrashAfterAnyStepLeavesOneCopy(t *testing.T) {
	t.Parallel()
	for _, step := range []string{"media", "create", "check", "move", "publish"} {
		t.Run(step, func(t *testing.T) {
			t.Parallel()
			w := newCopyWorld(t, "mastodon", "bluesky", "linkedin")
			w.serveFiles()
			crash := &crashingPosts{Posts: w.posts, step: step}
			w.service.SetPosts(crash)
			w.rule(nil, "mastodon", "bluesky", "linkedin")
			// The link alone is too long for Bluesky, so its copy moves to a draft.
			w.write("mastodon", "A picture from the launch https://openpost.example/"+strings.Repeat("a", 320), func(post *platform.AuthoredPost) {
				post.Media = []platform.AuthoredMedia{{Kind: platform.AuthoredImage, URL: copyPicture, AltText: "The launch"}}
			})
			w.pass(4 * time.Minute)
			require.NoError(t, w.service.Sweep(t.Context()))
			ctx, cancel := context.WithCancel(t.Context())
			crash.stop = cancel
			require.Error(t, w.service.CopyDue(ctx))
			require.True(t, crash.happened)
			w.pass(16 * time.Minute)
			w.cycle()
			w.cycle()
			require.Len(t, w.networks["linkedin"].live(), 1)
			require.Empty(t, w.networks["bluesky"].live())
			require.Equal(t, 2, w.count("publications"))
			require.Equal(t, 1, w.count("media_attachments"))
			require.Equal(t, "ask", w.item().State)
		})
	}
}

// crashingPosts does the step and then stops the worker before it learns so.
type crashingPosts struct {
	crossposts.Posts
	step     string
	stop     context.CancelFunc
	happened bool
}

func (c *crashingPosts) after(step string, err error) error {
	if err != nil || c.happened || step != c.step {
		return err
	}
	c.happened = true
	c.stop()
	return context.Canceled
}

func (c *crashingPosts) Create(ctx context.Context, authority workspaceaccess.StoredAuthority, key string, posts []crossposts.CopyPost, record crossposts.RecordPosts) ([]string, error) {
	ids, err := c.Posts.Create(ctx, authority, key, posts, record)
	return ids, c.after("create", err)
}

func (c *crashingPosts) Move(ctx context.Context, authority workspaceaccess.StoredAuthority, key, publicationID string, accountIDs []string, record crossposts.RecordPosts) error {
	return c.after("move", c.Posts.Move(ctx, authority, key, publicationID, accountIDs, record))
}

func (c *crashingPosts) Check(ctx context.Context, authority workspaceaccess.StoredAuthority, publicationID string) (crossposts.PostCheck, error) {
	check, err := c.Posts.Check(ctx, authority, publicationID)
	return check, c.after("check", err)
}

func (c *crashingPosts) Publish(ctx context.Context, authority workspaceaccess.StoredAuthority, key, publicationID string) error {
	return c.after("publish", c.Posts.Publish(ctx, authority, key, publicationID))
}

func (c *crashingPosts) ImportMedia(ctx context.Context, authority workspaceaccess.StoredAuthority, key string, media platform.AuthoredMedia) (string, error) {
	id, err := c.Posts.ImportMedia(ctx, authority, key, media)
	return id, c.after("media", err)
}

const copyPicture = "https://1.1.1.1/picture.png"

// serveFiles answers downloads of the networks' files and counts them.
func (w *copyWorld) serveFiles() *atomic.Int32 {
	w.t.Helper()
	var picture bytes.Buffer
	require.NoError(w.t, png.Encode(&picture, image.NewGray(image.Rect(0, 0, 640, 480))))
	downloads := &atomic.Int32{}
	w.media.mediaClient.Transport = mediaTransport(func(req *http.Request) (*http.Response, error) {
		downloads.Add(1)
		if !strings.HasSuffix(req.URL.Path, ".png") {
			return &http.Response{Request: req, StatusCode: http.StatusNotFound, Body: http.NoBody}, nil
		}
		return importResponse(req, bytes.NewReader(picture.Bytes()), int64(picture.Len())), nil
	})
	return downloads
}

func TestTwoWorkersMakeOneCopy(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	w.rule(nil, "mastodon", "bluesky")
	for i := range 6 {
		w.write("mastodon", fmt.Sprintf("Lesson number %d from building in public", i))
	}
	w.pass(4 * time.Minute)
	for _, run := range []func(context.Context) error{w.service.Sweep, w.service.CopyDue} {
		var group errgroup.Group
		for range 4 {
			group.Go(func() error { return run(t.Context()) })
		}
		require.NoError(t, group.Wait())
	}
	w.settle()
	w.cycle()
	require.Len(t, w.networks["bluesky"].live(), 6)
	require.Equal(t, 6, w.count("publications"))
	require.Equal(t, 1, w.networks["mastodon"].lists-2, "two workers never read one account at once")
}

// OpenPost's own post is already on the network while OpenPost still waits for
// the answer that names it.
func TestAPostPublishedByOpenPostIsNeverCopied(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	w.rule(nil, "mastodon", "bluesky")
	answer := make(chan struct{})
	w.networks["mastodon"].change(func(n *copyNetwork) { n.hold = answer })
	var post PublicationResponse
	w.ask(http.MethodPost, "/publications", `{"workspace_id":"workspace-1","title":"","source_text":"Sent from OpenPost","content_profile":"short_text","renditions":[{"social_account_id":"mastodon","profile":"short_text","body":"Sent from OpenPost"}]}`, &post)
	w.ask(http.MethodPost, "/publications/"+post.ID+"/publish-now", fmt.Sprintf(`{"expected_revision":%d}`, post.Revision), nil)
	require.Eventually(t, func() bool { return len(w.networks["mastodon"].live()) == 1 }, 20*time.Second, 10*time.Millisecond)

	for range 2 {
		w.pass(4 * time.Minute)
		require.NoError(t, w.service.Sweep(t.Context()))
		require.NoError(t, w.service.CopyDue(t.Context()))
	}
	require.Equal(t, 1, w.count("crosspost_items"), "the post waits until it is known whose it is")
	require.Empty(t, w.items())

	close(answer)
	w.settle()
	w.cycle()
	require.Empty(t, w.networks["bluesky"].live())
	require.Zero(t, w.count("crosspost_items"))
	require.Equal(t, 1, w.count("publications"))
}

func TestAThreadIsCopiedWhenItsAuthorIsDone(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky", "linkedin")
	w.rule(nil, "mastodon", "bluesky", "linkedin")
	root := w.write("mastodon", "Three things we learned")
	w.pass(3 * time.Minute)
	w.reply("mastodon", root, "First, ask for money early", func(post *platform.AuthoredPost) { post.Audience = platform.AuthoredUnlisted })
	w.pass(time.Minute)
	require.NoError(t, w.service.Sweep(t.Context()))
	require.NoError(t, w.service.CopyDue(t.Context()))
	require.Zero(t, w.count("publications"), "the last part is one minute old")
	require.Equal(t, "waiting", w.item().State)
	w.reply("mastodon", root, "Second, answer every mail", func(post *platform.AuthoredPost) { post.Audience = platform.AuthoredUnlisted })
	w.cycle()
	w.cycle()

	parts := []string{"Three things we learned", "First, ask for money early", "Second, answer every mail"}
	require.Equal(t, parts, w.networks["bluesky"].live())
	require.Equal(t, []string{strings.Join(parts, "\n\n")}, w.networks["linkedin"].live(), "LinkedIn has no threads")
	require.Equal(t, 3, w.item().Parts)
	require.Equal(t, 1, w.count("publications"))
}

func TestPostsThatStayWhereTheyAre(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	w.rule(func(input *crossposts.CrosspostRuleInput) { input.SkipPhrase = "Just here" }, "mastodon", "bluesky")
	w.write("mastodon", "For followers only", func(post *platform.AuthoredPost) { post.Audience = platform.AuthoredLimited })
	w.write("mastodon", "Nobody knows who sees this", func(post *platform.AuthoredPost) { post.Audience = platform.AuthoredAudienceUnknown })
	w.write("mastodon", "Hello fediverse #NoCopy")
	w.write("mastodon", "A joke that works JUST HERE")
	w.write("mastodon", "They said it best", func(post *platform.AuthoredPost) { post.Kind = platform.AuthoredQuote })
	deleted := w.write("mastodon", "A typo I regret")
	w.write("mastodon", "Thanks!", func(post *platform.AuthoredPost) { post.Kind = platform.AuthoredReply })
	w.write("mastodon", "Somebody else's words", func(post *platform.AuthoredPost) { post.Kind = platform.AuthoredRepost })
	w.pass(4 * time.Minute)
	require.NoError(t, w.service.Sweep(t.Context()))
	w.networks["mastodon"].change(func(n *copyNetwork) {
		n.posts = slices.DeleteFunc(n.posts, func(post platform.AuthoredPost) bool { return post.ID == deleted.ID })
	})
	w.cycle()

	got := map[string]string{}
	for _, item := range w.items() {
		require.Equal(t, "skipped", item.State)
		got[item.Text] = item.Reason
	}
	require.Equal(t, map[string]string{
		"For followers only":          "Only public posts are copied.",
		"Nobody knows who sees this":  "Only public posts are copied.",
		"Hello fediverse #NoCopy":     "Marked with #nocopy.",
		"A joke that works JUST HERE": "Contains your phrase for posts that stay put.",
		"They said it best":           "Quotes another post, which would be missing in a copy.",
		"A typo I regret":             "You deleted it before it was copied.",
	}, got)
	require.Zero(t, w.count("publications"))
}

func (w *copyWorld) origin(accountID string) crossposts.CrosspostOrigin {
	w.t.Helper()
	var settings crossposts.CrosspostSettings
	w.ask(http.MethodGet, "/crosspost-rules?workspace_id=workspace-1", "", &settings)
	index := slices.IndexFunc(settings.Origins, func(origin crossposts.CrosspostOrigin) bool { return origin.AccountID == accountID })
	require.GreaterOrEqual(w.t, index, 0)
	return settings.Origins[index]
}

// Such a network says nothing about the audience of any post, so its page
// carries the warning. What it does say still counts.
func TestANetworkThatNeverTellsTheAudienceIsCopied(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "threads", "bluesky")
	w.networks["threads"].change(func(n *copyNetwork) {
		n.tells = platform.AuthoredPostSupport{AudienceUnknown: true, Note: "Nobody can tell who sees this."}
	})
	require.Equal(t, "Nobody can tell who sees this.", w.origin("threads").Note)
	require.False(t, w.origin("threads").ReviewRequired)
	w.rule(nil, "threads", "bluesky")
	w.write("threads", "The kiln is open", func(post *platform.AuthoredPost) { post.Audience = platform.AuthoredAudienceUnknown })
	w.write("threads", "Gone by tomorrow", func(post *platform.AuthoredPost) { post.Audience = platform.AuthoredLimited })
	w.cycle()
	require.Equal(t, []string{"The kiln is open"}, w.networks["bluesky"].live())
	got := map[string]string{}
	for _, item := range w.items() {
		got[item.Text] = item.State
	}
	require.Equal(t, map[string]string{"The kiln is open": "copied", "Gone by tomorrow": "skipped"}, got)
}

func TestAnOriginThatNeedsReviewOnlyLeavesDrafts(t *testing.T) {
	t.Parallel()
	const note = "Check each copy first."
	needsReview := func(n *copyNetwork) {
		n.tells = platform.AuthoredPostSupport{AudienceUnknown: true, NeedsReview: true, Note: note}
	}
	create := func(w *copyWorld, enabled, ask bool) *httptest.ResponseRecorder {
		return w.request(http.MethodPost, "/crosspost-rules", fmt.Sprintf(`{"workspace_id":"workspace-1","origin_account_id":"threads","destination_account_ids":["bluesky"],"enabled":%t,"ask_first":%t,"delay_minutes":0}`, enabled, ask))
	}

	t.Run("from the start", func(t *testing.T) {
		t.Parallel()
		w := newCopyWorld(t, "threads", "bluesky")
		w.networks["threads"].change(needsReview)
		require.True(t, w.origin("threads").ReviewRequired)
		refused := create(w, true, false)
		require.Equal(t, http.StatusBadRequest, refused.Code)
		require.Contains(t, refused.Body.String(), note)
		require.Zero(t, w.count("crosspost_rules"))
		require.Equal(t, http.StatusCreated, create(w, true, true).Code)
		w.write("threads", "Ask me")
		w.cycle()
		require.Empty(t, w.networks["bluesky"].live())
		require.Equal(t, map[string]string{"bluesky": "ask: "}, reasons(w.item()))
	})

	t.Run("later", func(t *testing.T) {
		t.Parallel()
		w := newCopyWorld(t, "threads", "bluesky")
		posts := &checkedLater{Posts: w.posts}
		w.service.SetPosts(posts)
		rule := w.rule(nil, "threads", "bluesky")
		w.write("threads", "On its way when that changed")
		w.cycle()
		require.Equal(t, "waiting", w.item().State)
		w.networks["threads"].change(needsReview)
		posts.done.Store(true)
		w.write("threads", "Written afterwards")
		w.cycle()
		w.cycle()
		require.Empty(t, w.networks["bluesky"].live())
		items := w.items()
		require.Len(t, items, 2)
		for _, item := range items {
			require.Equal(t, map[string]string{"bluesky": "ask: " + note}, reasons(item), item.Text)
		}
		require.Equal(t, 2, w.count("publications"))
		require.True(t, w.readRule().AskFirst, "the rule says what happens now")

		w.networks["threads"].change(func(n *copyNetwork) { n.tells = platform.AuthoredPostSupport{} })
		require.False(t, w.readRule().AskFirst, "nothing about it was stored")
		w.networks["threads"].change(needsReview)
		w.save(rule, func(input *crossposts.CrosspostRuleInput) { input.Enabled = false })
	})
}

func TestOnlyTaggedPostsAreCopiedWithoutTheirTag(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	w.rule(func(input *crossposts.CrosspostRuleInput) { input.OnlyTag = "#everywhere" }, "mastodon", "bluesky")
	w.write("mastodon", "Nobody asked for this one #everywhereelse")
	w.write("mastodon", "Now with a calendar. #Everywhere #buildinpublic")
	w.cycle()
	require.Equal(t, []string{"Now with a calendar. #buildinpublic"}, w.networks["bluesky"].live())
	require.Len(t, w.items(), 1)
}

func TestOneAccountWaitsWhileTheOtherGetsItsCopy(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky", "linkedin")
	w.rule(nil, "mastodon", "bluesky", "linkedin")
	link := "https://openpost.example/" + strings.Repeat("a", 320)
	w.write("mastodon", "Read this "+link)
	w.cycle()
	w.cycle()

	require.Equal(t, []string{"Read this " + link}, w.networks["linkedin"].live())
	require.Empty(t, w.networks["bluesky"].live())
	item := w.item()
	require.Equal(t, "ask", item.State)
	require.Equal(t, map[string]string{
		"bluesky": "ask: Bluesky allows 300 characters. This post has 355.", "linkedin": "copied: ",
	}, reasons(item))
	var notices []models.UserNotification
	require.NoError(t, w.db.NewSelect().Model(&notices).Where("type = ?", notifications.TypeCopyNeedsDecision).Scan(t.Context()))
	require.Len(t, notices, 1)
	require.Equal(t, "user-1", notices[0].UserID)
	require.Equal(t, "Bluesky allows 300 characters. This post has 355.", notices[0].Body)
	held := item.Destinations[0].PublicationID
	require.Contains(t, notices[0].Href, held)
	var draft PublicationResponse
	w.ask(http.MethodGet, "/publications/"+held, "", &draft)
	require.Equal(t, models.PublicationStatusDraft, draft.Status)
	require.Len(t, draft.Renditions, 1)
	require.Equal(t, "bluesky", draft.Renditions[0].SocialAccountID)
	require.Equal(t, "Read this "+link, draft.SourceText)
	require.NotNil(t, draft.CopiedFrom)

	var again struct {
		PublicationID string `json:"publication_id"`
	}
	w.ask(http.MethodPost, "/crosspost-items/"+item.ID+"/draft?workspace_id=workspace-1", "", &again)
	require.Equal(t, held, again.PublicationID, "the draft that waits is the one to open")
}

func TestWhatACopyWouldLoseWaitsForItsPerson(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	downloads := w.serveFiles()
	w.rule(nil, "mastodon", "bluesky")
	picture := func(url string) platform.AuthoredMedia {
		return platform.AuthoredMedia{Kind: platform.AuthoredImage, URL: url, Width: 640, Height: 480}
	}
	w.write("mastodon", "Which one do you like?", func(post *platform.AuthoredPost) { post.HasPoll = true })
	w.write("mastodon", "Join us tonight", func(post *platform.AuthoredPost) { post.OtherParts = []string{"a live audio room"} })
	w.write("mastodon", "Spoilers for the finale", func(post *platform.AuthoredPost) { post.ContentWarning = "TV" })
	w.write("mastodon", "Eleven pictures", func(post *platform.AuthoredPost) {
		for range 11 {
			post.Media = append(post.Media, picture(copyPicture))
		}
	})
	w.write("mastodon", "A file that is kept back", func(post *platform.AuthoredPost) { post.Media = []platform.AuthoredMedia{picture("")} })
	w.write("mastodon", "A file that is gone", func(post *platform.AuthoredPost) {
		post.Media = []platform.AuthoredMedia{picture("https://1.1.1.1/gone.jpg?signature=secret")}
	})
	for range 4 {
		w.cycle()
	}
	got := map[string]string{}
	for _, item := range w.items() {
		require.Equal(t, "ask", item.State, item.Text)
		got[item.Text] = item.Destinations[0].Reason
	}
	require.Equal(t, map[string]string{
		"Which one do you like?":   "Has a poll, which would be missing in a copy.",
		"Join us tonight":          "Has a live audio room, which would be missing in a copy.",
		"Spoilers for the finale":  "Bluesky cannot show your content warning.",
		"Eleven pictures":          "Bluesky takes 10 files in one post. This post has 11.",
		"A file that is kept back": "Mastodon did not hand out a picture. Add it, then publish.",
		"A file that is gone":      "OpenPost could not download a picture from Mastodon. Add it, then publish.",
	}, got)
	require.Empty(t, w.networks["bluesky"].live())
	require.EqualValues(t, 4, downloads.Load(), "one good file, and three tries for the one that is gone")
	require.Equal(t, 6, w.noticeCount())

	// A signed address opens the file for anyone, so no table may keep it.
	var tables []string
	require.NoError(t, w.db.NewRaw(`SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'`).Scan(t.Context(), &tables))
	require.NotEmpty(t, tables)
	for _, table := range tables {
		kept, err := w.db.NewSelect().TableExpr("? AS stored", bun.Ident(table)).Where("stored::text LIKE '%signature=secret%'").Exists(t.Context())
		require.NoError(t, err)
		require.False(t, kept, table)
	}
}

// Bluesky serves every file from one address. Only the query tells them apart.
func TestEveryPictureOfAPostIsCopied(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "bluesky", "linkedin")
	w.media.mediaClient.Transport = mediaTransport(func(req *http.Request) (*http.Response, error) {
		var picture bytes.Buffer
		side := 100 * len(req.URL.Query().Get("cid"))
		if err := png.Encode(&picture, image.NewGray(image.Rect(0, 0, side, side))); err != nil {
			return nil, err
		}
		return importResponse(req, bytes.NewReader(picture.Bytes()), int64(picture.Len())), nil
	})
	w.rule(nil, "bluesky", "linkedin")
	w.write("bluesky", "Three pictures from the launch", func(post *platform.AuthoredPost) {
		for _, file := range []string{"a", "bb", "ccc"} {
			post.Media = append(post.Media, platform.AuthoredMedia{
				Kind: platform.AuthoredImage, ID: file, URL: "https://1.1.1.1/xrpc/com.atproto.sync.getBlob?cid=" + file, AltText: "Picture " + file,
			})
		}
	})
	w.cycle()
	w.cycle()
	require.Len(t, w.networks["linkedin"].live(), 1)
	var post PublicationResponse
	w.ask(http.MethodGet, "/publications/"+w.item().Destinations[0].PublicationID, "", &post)
	files := map[string]string{}
	for _, media := range post.Segments[0].Media {
		files[media.ID] = media.AltText
	}
	require.Len(t, files, 3)
	require.Equal(t, 3, w.count("media_attachments"))
}

// Videos are larger than what other links may bring in.
func TestALongVideoIsCopied(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	const size = 60 << 20
	w.media.mediaClient.Transport = mediaTransport(func(req *http.Request) (*http.Response, error) {
		start := []byte("\x00\x00\x00\x20ftypisom\x00\x00\x02\x00isomiso2avc1mp41")
		res := importResponse(req, io.MultiReader(bytes.NewReader(start), io.LimitReader(zeroes{}, size-int64(len(start)))), size)
		res.Header.Set("Content-Type", "video/mp4")
		return res, nil
	})
	w.rule(nil, "mastodon", "bluesky")
	id, err := w.posts.ImportMedia(t.Context(), w.authority(), "video", platform.AuthoredMedia{Kind: platform.AuthoredVideo, ID: "1", URL: "https://1.1.1.1/talk.mp4"})
	require.NoError(t, err)
	var stored models.MediaAttachment
	require.NoError(t, w.db.NewSelect().Model(&stored).Where("id = ?", id).Scan(t.Context()))
	require.EqualValues(t, size, stored.Size)
	require.Equal(t, "video/mp4", stored.MimeType)
}

type zeroes struct{}

func (zeroes) Read(p []byte) (int, error) { clear(p); return len(p), nil }

// authority is the access of the person who turned the first rule on.
func (w *copyWorld) authority() workspaceaccess.StoredAuthority {
	w.t.Helper()
	var raw string
	require.NoError(w.t, w.db.NewSelect().Model((*models.CrosspostRule)(nil)).Column("authority").Limit(1).Scan(w.t.Context(), &raw))
	var authority workspaceaccess.StoredAuthority
	require.NoError(w.t, json.Unmarshal([]byte(raw), &authority))
	return authority
}

// slowPosts lets a test decide about a file before it is downloaded.
type slowPosts struct {
	crossposts.Posts
	before func() error
}

func (p slowPosts) ImportMedia(ctx context.Context, authority workspaceaccess.StoredAuthority, key string, media platform.AuthoredMedia) (string, error) {
	if err := p.before(); err != nil {
		return "", err
	}
	return p.Posts.ImportMedia(ctx, authority, key, media)
}

func TestWaitingForADownloadSlotIsNoFailure(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	w.serveFiles()
	busy := atomic.Int32{}
	w.service.SetPosts(slowPosts{w.posts, func() error {
		if busy.Add(1) <= 5 {
			return crossposts.ErrBusy
		}
		return nil
	}})
	w.rule(nil, "mastodon", "bluesky")
	w.write("mastodon", "A picture from the launch", func(post *platform.AuthoredPost) {
		post.Media = []platform.AuthoredMedia{{Kind: platform.AuthoredImage, URL: copyPicture}}
	})
	for range 5 {
		w.cycle()
	}
	require.Equal(t, []string{"A picture from the launch"}, w.networks["bluesky"].live())
}

// secondWorkspace has its own accounts on the same networks and a rule for
// posts with a hashtag.
func (w *copyWorld) secondWorkspace(tag, origin, destination string) {
	w.t.Helper()
	rows := make([]any, 0, 4)
	rows = append(rows,
		&models.Workspace{ID: "workspace-2", OrganizationID: "organization-1", Name: "Shop"},
		&models.WorkspaceMember{WorkspaceID: "workspace-2", UserID: "user-1", Role: models.WorkspaceRoleAdmin},
	)
	for _, name := range []string{origin, destination} {
		var account models.SocialAccount
		require.NoError(w.t, w.db.NewSelect().Model(&account).Where("id = ?", name).Scan(w.t.Context()))
		account.ID, account.Slug, account.WorkspaceID, account.OAuthGrantID = name+"-2", name+"-2", "workspace-2", ""
		rows = append(rows, &account)
	}
	for _, row := range rows {
		_, err := w.db.NewInsert().Model(row).Exec(w.t.Context())
		require.NoError(w.t, err)
	}
	w.signIn()
	w.ask(http.MethodPost, "/crosspost-rules", fmt.Sprintf(
		`{"workspace_id":"workspace-2","origin_account_id":"%s-2","destination_account_ids":["%s-2"],"enabled":true,"ask_first":false,"delay_minutes":0,"only_tag":%q}`, origin, destination, tag), nil)
}

func TestASlowFileHoldsUpNoOtherWorkspace(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	w.serveFiles()
	arrived := atomic.Bool{}
	w.service.SetPosts(slowPosts{w.posts, func() error {
		deadline := time.Now().Add(20 * time.Second)
		for !arrived.Load() && time.Now().Before(deadline) {
			arrived.Store(len(w.networks["bluesky"].live()) > 0)
			time.Sleep(5 * time.Millisecond)
		}
		return nil
	}})
	w.rule(nil, "mastodon", "bluesky")
	w.secondWorkspace("shop", "mastodon", "bluesky")
	w.write("mastodon", "A long talk", func(post *platform.AuthoredPost) {
		post.Media = []platform.AuthoredMedia{{Kind: platform.AuthoredImage, URL: copyPicture}}
	})
	w.write("mastodon", "A short note #shop")
	w.cycle()
	require.True(t, arrived.Load(), "the short note waited for the long talk")
	require.Equal(t, []string{"A short note", "A long talk", "A short note #shop"}, w.networks["bluesky"].live())
}

func (w *copyWorld) noticeCount() int {
	w.t.Helper()
	count, err := w.db.NewSelect().Model((*models.UserNotification)(nil)).Where("type = ?", notifications.TypeCopyNeedsDecision).Count(w.t.Context())
	require.NoError(w.t, err)
	return int(count)
}

func TestALongPostBecomesAThreadWithItsPictureFirst(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky", "linkedin")
	w.serveFiles()
	w.rule(nil, "mastodon", "bluesky", "linkedin")
	first, second := strings.TrimSpace(strings.Repeat("We talked to users. ", 12)), strings.TrimSpace(strings.Repeat("Then we built it. ", 12))
	w.write("mastodon", first+"\n\n"+second, func(post *platform.AuthoredPost) {
		post.Media = []platform.AuthoredMedia{{Kind: platform.AuthoredImage, URL: copyPicture, AltText: "Our desk"}}
	})
	w.cycle()
	w.cycle()
	require.Equal(t, []string{first, second}, w.networks["bluesky"].live())
	require.Equal(t, []string{first + "\n\n" + second}, w.networks["linkedin"].live())
	item := w.item()
	require.Equal(t, "copied", item.State)
	require.Equal(t, 2, w.count("publications"), "accounts that need another number of posts have their own")
	var thread PublicationResponse
	w.ask(http.MethodGet, "/publications/"+item.Destinations[0].PublicationID, "", &thread)
	require.Len(t, thread.Segments, 2)
	require.Len(t, thread.Segments[0].Media, 1)
	require.Equal(t, "Our desk", thread.Segments[0].Media[0].AltText)
	require.Empty(t, thread.Segments[1].Media)
}

func TestReadingXStopsWithItsBudgetAndStartsAgain(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "x", "bluesky")
	var settings crossposts.CrosspostSettings
	w.ask(http.MethodGet, "/crosspost-rules?workspace_id=workspace-1", "", &settings)
	origin := settings.Origins[slices.IndexFunc(settings.Origins, func(origin crossposts.CrosspostOrigin) bool { return origin.AccountID == "x" })]
	require.False(t, origin.Available)
	require.Contains(t, origin.Unavailable, "no budget")

	// The first day of a month, so that only the budget can end the reading.
	w.pass(usage.MonthStart(time.Now().UTC()).AddDate(0, 2, 1).Sub(time.Now().UTC()))
	// One read of the list holds 20 posts at half a cent, so this pays for one.
	require.NoError(t, w.costs.SetProviderCostPolicy(usage.NewXProviderCostPolicy(104_000, 0, 0)))
	w.rule(nil, "x", "bluesky")
	w.write("x", "Posted on X before the money ran out")
	w.pass(4 * time.Minute)
	require.NoError(t, w.service.Sweep(t.Context()))
	lists := w.networks["x"].lists
	require.Equal(t, 1, lists)
	require.NoError(t, w.service.CopyDue(t.Context()))
	require.Zero(t, w.networks["x"].threads, "150,000 more would exceed the budget")
	w.cycle()
	rule := w.readRule()
	require.Equal(t, "paused", rule.State)
	next := usage.MonthStart(w.now()).AddDate(0, 1, 0)
	require.Equal(t, "This workspace used its monthly X budget. Copying starts again on "+next.Format("2 January")+".", rule.StateMessage)
	require.Equal(t, lists, w.networks["x"].lists)

	w.pass(next.Sub(w.now()) + time.Hour)
	require.NoError(t, w.costs.SetProviderCostPolicy(usage.NewXProviderCostPolicy(5_000_000, 0, 0)))
	w.write("x", "Posted on X in the new month")
	w.cycle()
	w.cycle()
	require.Equal(t, "watching", w.readRule().State)
	require.Equal(t, []string{"Posted on X in the new month"}, w.networks["bluesky"].live())
	for _, item := range w.items() {
		if item.State == "skipped" {
			require.Equal(t, "Noticed too late", item.Reason)
		}
	}
	var open int
	require.NoError(t, w.db.NewSelect().Table("provider_usage_reservations").ColumnExpr("COUNT(*)").Scan(t.Context(), &open))
	require.Zero(t, open, "every read is settled")
}

func TestALostPermissionStopsReadingUntilTheAccountIsReconnected(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	w.rule(nil, "mastodon", "bluesky")
	w.networks["mastodon"].change(func(n *copyNetwork) {
		n.readErr = platform.NewNativePostError(platform.NativePostPermissionRequired, "", 0)
	})
	for range 3 {
		w.cycle()
	}
	require.Equal(t, 1, w.networks["mastodon"].lists, "a refused connection is not asked again")
	rule := w.readRule()
	require.Equal(t, "reconnect", rule.State)
	require.Equal(t, "Reconnect Mastodon (@owner) so OpenPost can read its new posts.", rule.StateMessage)
	notices, err := w.db.NewSelect().Model((*models.UserNotification)(nil)).Where("user_id = 'user-1'").Count(t.Context())
	require.NoError(t, err)
	require.EqualValues(t, 1, notices)

	w.networks["mastodon"].change(func(n *copyNetwork) { n.readErr = nil })
	w.write("mastodon", "Written while OpenPost could not look")
	w.cycle()
	require.Empty(t, w.networks["bluesky"].live())
	_, err = w.db.NewUpdate().Model((*models.OAuthGrant)(nil)).Set("consented_at = ?", w.now()).Where("provider = 'mastodon'").Exec(t.Context())
	require.NoError(t, err)
	w.cycle()
	w.cycle()
	require.Equal(t, "watching", w.readRule().State)
	require.Equal(t, []string{"Written while OpenPost could not look"}, w.networks["bluesky"].live())
}

func TestNetworkTroubleWaitsAsLongAsAsked(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	rule := w.rule(nil, "mastodon", "bluesky")
	w.networks["mastodon"].change(func(n *copyNetwork) {
		n.readErr = platform.NewNativePostError(platform.NativePostRateLimited, "", 2*time.Hour)
	})
	checkNow := func() {
		w.request(http.MethodPost, "/crosspost-rules/"+rule.ID+"/check?workspace_id=workspace-1", "")
	}
	w.networks["mastodon"].during = checkNow
	w.cycle()
	w.networks["mastodon"].during = nil
	require.Equal(t, 1, w.networks["mastodon"].lists)
	checkNow()
	w.cycle()
	require.Equal(t, 1, w.networks["mastodon"].lists, "checking now does not overrule the network")

	w.networks["mastodon"].change(func(n *copyNetwork) { n.readErr = errors.New("connection reset") })
	w.pass(2 * time.Hour)
	for range 6 {
		w.cycle()
	}
	require.LessOrEqual(t, w.networks["mastodon"].lists, 6, "an outage is asked about less and less often")
	require.Equal(t, "paused", w.readRule().State)
	w.networks["mastodon"].change(func(n *copyNetwork) { n.readErr = nil })
	w.write("mastodon", "Back again")
	w.pass(time.Hour)
	w.cycle()
	require.Equal(t, "watching", w.readRule().State)
	require.Equal(t, []string{"Back again"}, w.networks["bluesky"].live())
}

func TestAnOldPostIsListedButNotCopied(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	w.rule(nil, "mastodon", "bluesky")
	w.write("mastodon", "Written at the start of a long outage")
	w.pass(25 * time.Hour)
	w.cycle()
	item := w.item()
	require.Equal(t, "skipped", item.State)
	require.Equal(t, "Noticed too late", item.Reason)
	require.Zero(t, w.count("publications"))

	var draft struct {
		PublicationID string `json:"publication_id"`
	}
	w.ask(http.MethodPost, "/crosspost-items/"+item.ID+"/draft?workspace_id=workspace-1", "", &draft)
	require.Equal(t, "ask", w.item().State)
	w.cycle()
	require.Empty(t, w.networks["bluesky"].live(), "only its person publishes this draft")
}

func TestCopiesNeedThePersonWhoTurnedThemOn(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	rule := w.rule(nil, "mastodon", "bluesky")
	w.write("mastodon", "Written just before they left")
	w.pass(4 * time.Minute)
	require.NoError(t, w.service.Sweep(t.Context()))
	// user-1 reads on, and only lost the right to manage the workspace.
	_, err := w.db.ExecContext(t.Context(), "UPDATE workspace_members SET role = 'editor' WHERE user_id = 'user-1'")
	require.NoError(t, err)
	lists := w.networks["mastodon"].lists
	w.cycle()
	require.Equal(t, lists, w.networks["mastodon"].lists)
	require.Zero(t, w.count("publications"))
	got := w.readRule()
	require.Equal(t, "unavailable", got.State)
	require.Contains(t, got.StateMessage, "can no longer manage this workspace")

	_, err = w.db.ExecContext(t.Context(), "UPDATE workspace_members SET role = 'admin' WHERE user_id = 'user-1'")
	require.NoError(t, err)
	w.pass(30 * time.Minute)
	w.cycle()
	require.Equal(t, "watching", w.readRule().State)
	require.Equal(t, []string{"Written just before they left"}, w.networks["bluesky"].live())
	require.Equal(t, rule.Revision, w.readRule().Revision)
}

func TestARuleThatIsTurnedOffCopiesNothingMore(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	rule := w.rule(func(input *crossposts.CrosspostRuleInput) { input.DelayMinutes = 60 }, "mastodon", "bluesky")
	w.write("mastodon", "Written while the rule was on")
	w.cycle()
	require.Equal(t, "waiting", w.item().State)
	rule = w.save(rule, func(input *crossposts.CrosspostRuleInput) { input.Enabled = false })
	require.Equal(t, "off", rule.State)
	require.Equal(t, "skipped", w.item().State)
	w.write("mastodon", "Written while the rule was off")
	w.pass(time.Minute)
	w.save(rule, func(input *crossposts.CrosspostRuleInput) { input.Enabled, input.DelayMinutes = true, 0 })
	w.write("mastodon", "Written after it was turned on again")
	w.pass(2 * time.Hour)
	w.cycle()
	w.cycle()
	require.Equal(t, []string{"Written after it was turned on again"}, w.networks["bluesky"].live())
	require.Len(t, w.items(), 2)
}

// checkedLater is a post whose files are still examined.
type checkedLater struct {
	crossposts.Posts
	done atomic.Bool
}

func (p *checkedLater) Check(ctx context.Context, authority workspaceaccess.StoredAuthority, publicationID string) (crossposts.PostCheck, error) {
	if !p.done.Load() {
		return crossposts.PostCheck{Wait: true}, nil
	}
	return p.Posts.Check(ctx, authority, publicationID)
}

func TestAChangedRuleStopsCopiesOnTheirWay(t *testing.T) {
	t.Parallel()
	for name, want := range map[string]struct {
		edit    func(*crossposts.CrosspostRuleInput)
		live    int
		reasons map[string]string
		notices int
	}{
		"turned off": {
			edit:    func(input *crossposts.CrosspostRuleInput) { input.Enabled = false },
			reasons: map[string]string{"bluesky": "ask: The rule was turned off before this was copied.", "linkedin": "ask: The rule was turned off before this was copied."},
		},
		"asks first": {
			edit:    func(input *crossposts.CrosspostRuleInput) { input.AskFirst = true },
			reasons: map[string]string{"bluesky": "ask: ", "linkedin": "ask: "}, notices: 1,
		},
		"account taken out": {
			edit:    func(input *crossposts.CrosspostRuleInput) { input.DestinationAccountIDs = []string{"linkedin"} },
			live:    1,
			reasons: map[string]string{"bluesky": "ask: You took this account out of the rule.", "linkedin": "copied: "}, notices: 1,
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			w := newCopyWorld(t, "mastodon", "bluesky", "linkedin")
			posts := &checkedLater{Posts: w.posts}
			w.service.SetPosts(posts)
			rule := w.rule(nil, "mastodon", "bluesky", "linkedin")
			w.write("mastodon", "Written while the rule was on")
			w.cycle()
			require.Equal(t, 1, w.count("publications"))
			require.Equal(t, "waiting", w.item().State)

			w.save(rule, want.edit)
			posts.done.Store(true)
			w.cycle()
			w.cycle()
			require.Empty(t, w.networks["bluesky"].live())
			require.Len(t, w.networks["linkedin"].live(), want.live)
			require.Equal(t, want.reasons, reasons(w.item()))
			require.Equal(t, want.notices, w.noticeCount())
		})
	}
}

// A worker stopped right after it sent a copy, and then the rule changed.
func TestAChangedRuleLeavesWhatWasSentAlone(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	crash := &crashingPosts{Posts: w.posts, step: "publish"}
	w.service.SetPosts(crash)
	rule := w.rule(nil, "mastodon", "bluesky")
	w.write("mastodon", "Sent just before the change")
	w.pass(4 * time.Minute)
	require.NoError(t, w.service.Sweep(t.Context()))
	ctx, cancel := context.WithCancel(t.Context())
	crash.stop = cancel
	require.Error(t, w.service.CopyDue(ctx))
	w.settle()
	w.save(rule, func(input *crossposts.CrosspostRuleInput) { input.AskFirst = true })
	w.pass(16 * time.Minute)
	w.cycle()
	require.Equal(t, []string{"Sent just before the change"}, w.networks["bluesky"].live())
	require.Equal(t, "copied", w.item().State)
	require.Zero(t, w.noticeCount())
}

// A copy that may be live is never offered as one that failed.
func TestACopyTheNetworkDidNotConfirmIsForItsPersonToCheck(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	w.networks["bluesky"].change(func(n *copyNetwork) { n.lost = errors.New("connection reset") })
	w.rule(nil, "mastodon", "bluesky")
	w.write("mastodon", "Nobody knows whether this arrived")
	w.cycle()
	w.cycle()
	item := w.item()
	require.Equal(t, "ask", item.State)
	require.Equal(t, "ask", item.Destinations[0].State)
	require.Contains(t, item.Destinations[0].Reason, "may already be live")
	require.NotEmpty(t, item.Destinations[0].PublicationID)
}

// refusingPosts is an owner of publications that does not take a post.
type refusingPosts struct{ crossposts.Posts }

func (refusingPosts) Create(context.Context, workspaceaccess.StoredAuthority, string, []crossposts.CopyPost, crossposts.RecordPosts) ([]string, error) {
	return nil, &crossposts.Refusal{Message: "A post holds 100 files at most."}
}

func TestAPostOpenPostCannotHoldEndsWithTheReason(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	w.service.SetPosts(refusingPosts{w.posts})
	w.rule(nil, "mastodon", "bluesky")
	w.write("mastodon", "Too much for one post")
	w.cycle()
	item := w.item()
	require.Equal(t, "skipped", item.State)
	require.Equal(t, "A post holds 100 files at most.", item.Reason)
}

func TestAnAccountGetsAPostOnce(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky", "linkedin", "threads")
	w.rule(nil, "mastodon", "bluesky", "linkedin")
	w.rule(nil, "mastodon", "linkedin", "threads")
	var sent PublicationResponse
	w.ask(http.MethodPost, "/publications", `{"workspace_id":"workspace-1","title":"","source_text":"We raised  prices, and here is why","content_profile":"short_text","renditions":[{"social_account_id":"threads","profile":"short_text","body":"We raised  prices, and here is why"}]}`, &sent)
	w.ask(http.MethodPost, "/publications/"+sent.ID+"/publish-now", fmt.Sprintf(`{"expected_revision":%d}`, sent.Revision), nil)
	w.settle()
	w.write("mastodon", "We raised prices, and here is why")
	w.cycle()
	w.cycle()
	for name, want := range map[string]int{"bluesky": 1, "linkedin": 1, "threads": 1} {
		require.Len(t, w.networks[name].live(), want, name)
	}
	said := map[string]bool{}
	for _, item := range w.items() {
		for _, destination := range item.Destinations {
			said[destination.Reason] = true
		}
	}
	require.Contains(t, said, "Already posted there")
	require.Contains(t, said, "Another rule already copied it there.")
}

// Someone writes the same words on two watched networks by hand.
func TestTheSamePostWrittenTwiceIsCopiedOnce(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky", "linkedin")
	w.rule(nil, "mastodon", "linkedin", "bluesky")
	w.rule(nil, "bluesky", "linkedin", "mastodon")
	w.write("mastodon", "Our second product is out today")
	w.write("bluesky", "Our second product is out today")
	w.cycle()
	w.cycle()
	require.Equal(t, []string{"Our second product is out today"}, w.networks["linkedin"].live())
	require.Empty(t, w.networks["bluesky"].live(), "it is there already, written by hand")
	require.Empty(t, w.networks["mastodon"].live(), "it is there already, written by hand")
	for _, item := range w.items() {
		require.Equal(t, "Already posted there", item.Destinations[1].Reason)
		require.NotEqual(t, "failed", item.State)
	}
}

// A connected app learns about rules and posts only when it was given every
// account in them.
func TestConnectedAppsSeeOnlyWhatTheyWereGiven(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky", "linkedin")
	w.rule(nil, "mastodon", "bluesky", "linkedin")
	w.write("mastodon", "Our numbers for the year")
	w.cycle()
	w.cycle()
	publicationID := w.item().Destinations[0].PublicationID

	insert := func(row any) {
		_, err := w.db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	insert(&models.ExternalApplication{ID: "app", ClientID: "app-client", Name: "Studio", ClientType: "public", AllowedScopes: "mcp:full"})
	insert(&models.ExternalAppInstallation{ID: "install", ApplicationID: "app", SponsorUserID: "user-1", Scopes: "mcp:full", TokenFamilyID: "family"})
	insert(&models.ExternalAppWorkspaceGrant{InstallationID: "install", WorkspaceID: "workspace-1", OrganizationID: "organization-1"})
	actor := workspaceaccess.ActorFacts{UserID: "user-1", ExternalInstallationID: "install"}
	grant := func(account string) {
		insert(&models.ExternalAppAccountGrant{InstallationID: "install", WorkspaceID: "workspace-1", SocialAccountID: account})
	}
	look := func() (rules, items int, copiedFrom *publicationservice.CopiedFrom) {
		settings, err := w.service.Settings(t.Context(), "workspace-1", actor)
		require.NoError(t, err)
		page, err := w.service.Items(t.Context(), "workspace-1", actor, crossposts.ItemFilter{})
		require.NoError(t, err)
		posts := []PublicationResponse{{ID: publicationID}}
		require.NoError(t, attachOriginals(middleware.WithActor(t.Context(), actor), w.db, posts))
		return len(settings.Rules), len(page.Items), posts[0].CopiedFrom
	}
	grant("bluesky")
	grant("linkedin")
	rules, items, from := look()
	require.Zero(t, rules)
	require.Zero(t, items)
	require.Nil(t, from)
	grant("mastodon")
	rules, items, from = look()
	require.Equal(t, 1, rules)
	require.Equal(t, 1, items)
	require.NotNil(t, from)
}

func TestRuleChoicesThatCannotWork(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	insert := func(id, platformName, accountID string) {
		_, err := w.db.NewInsert().Model(&models.SocialAccount{ID: id, WorkspaceID: "workspace-1", Platform: platformName, Slug: id, AccountID: accountID, InstanceURL: copyServer, AccessTokenEnc: []byte("token"), IsActive: true}).Exec(t.Context())
		require.NoError(t, err)
	}
	insert("same-person", "mastodon", "owner")
	for name, body := range map[string]string{
		"its own account":    `"origin_account_id":"mastodon","destination_account_ids":["mastodon"]`,
		"the same identity":  `"origin_account_id":"mastodon","destination_account_ids":["same-person"]`,
		"no account":         `"origin_account_id":"mastodon","destination_account_ids":[]`,
		"an unknown account": `"origin_account_id":"mastodon","destination_account_ids":["elsewhere"]`,
		"twice":              `"origin_account_id":"mastodon","destination_account_ids":["bluesky","bluesky"]`,
		"two hashtags":       `"origin_account_id":"mastodon","destination_account_ids":["bluesky"],"only_tag":"one two"`,
	} {
		rec := w.request(http.MethodPost, "/crosspost-rules", `{"workspace_id":"workspace-1","enabled":true,"ask_first":false,"delay_minutes":0,`+body+`}`)
		require.Equal(t, http.StatusBadRequest, rec.Code, name+": "+rec.Body.String())
	}
	require.Zero(t, w.count("crosspost_rules"))

	rule := w.rule(nil, "mastodon", "bluesky")
	stale := rule
	w.save(rule, func(input *crossposts.CrosspostRuleInput) { input.AskFirst = true })
	rec := w.request(http.MethodPut, "/crosspost-rules/"+rule.ID, fmt.Sprintf(`{"workspace_id":"workspace-1","expected_revision":%d,"origin_account_id":"mastodon","destination_account_ids":["bluesky"],"enabled":false,"ask_first":false,"delay_minutes":0}`, stale.Revision))
	require.Equal(t, http.StatusConflict, rec.Code)
	_, err := w.db.ExecContext(t.Context(), "DELETE FROM social_accounts WHERE id = 'bluesky'")
	require.NoError(t, err)
	require.Equal(t, "unavailable", w.readRule().State)
	w.ask(http.MethodDelete, "/crosspost-rules/"+rule.ID+"?workspace_id=workspace-1", "", nil)
	require.Zero(t, w.count("crosspost_sources"))
}

// The history ends after 90 days. What keeps a second copy away does not.
func TestTheHistoryEndsButAPostIsNotCopiedAgain(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	rule := w.rule(nil, "mastodon", "bluesky")
	original := w.write("mastodon", "Written a season ago")
	w.cycle()
	w.cycle()
	require.Equal(t, "copied", w.item().State)
	removed, err := dataretention.PurgeCrosspostItems(t.Context(), w.db, w.now().AddDate(0, 0, 89))
	require.NoError(t, err)
	require.Zero(t, removed)
	w.pass(91 * 24 * time.Hour)
	removed, err = dataretention.PurgeCrosspostItems(t.Context(), w.db, w.now())
	require.NoError(t, err)
	require.EqualValues(t, 1, removed)
	w.cycle()
	require.Empty(t, w.items(), "the network still lists the post")
	require.Equal(t, 1, w.count("crosspost_copies"))

	// Even a history that is seen again meets the kept copy.
	_, err = w.db.NewInsert().Model(&models.CrosspostItem{
		ID: "again", WorkspaceID: "workspace-1", RuleID: rule.ID, OriginAccountID: "mastodon", OriginalID: original.ID,
		PostedAt: w.now(), LastPartAt: w.now(), Parts: 1, State: models.CrosspostItemWaiting, DueAt: w.now(), CreatedAt: w.now(),
	}).Exec(t.Context())
	require.NoError(t, err)
	w.cycle()
	require.Len(t, w.networks["bluesky"].live(), 1)
}

// The registry, the lane and the service meet only in the worker.
func TestTheWorkerRunsBothJobsAgain(t *testing.T) {
	t.Parallel()
	w := newCopyWorld(t, "mastodon", "bluesky")
	w.rule(nil, "mastodon", "bluesky")
	w.write("mastodon", "Noticed by the worker")
	w.pass(4 * time.Minute)
	require.NoError(t, w.service.Schedule(t.Context()))
	require.NoError(t, w.service.Schedule(t.Context()), "a second start adds nothing")
	worker := queue.NewWorker(w.db, "copies", 10*time.Millisecond, queue.Services{Crossposts: w.service})
	worker.SetLane(jobregistry.LaneCrossposts)
	require.NoError(t, worker.ValidateExecutors())
	go worker.Start(t.Context())
	t.Cleanup(func() {
		worker.Quiesce()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		require.NoError(t, worker.Wait(ctx))
	})
	for _, kind := range []string{jobregistry.TypeCrosspostSweep, jobregistry.TypeCrosspostCopy} {
		require.Eventually(t, func() bool {
			var jobs []models.Job
			err := w.db.NewSelect().Model(&jobs).Where("type = ?", kind).Scan(t.Context())
			return err == nil && len(jobs) == 1 && jobs[0].Status == "pending" && time.Until(jobs[0].RunAt) > 30*time.Second
		}, 20*time.Second, 10*time.Millisecond, kind)
	}
	require.Equal(t, 1, w.networks["mastodon"].lists)
}

// watchedCrowd is a network of many accounts that takes time to answer.
type watchedCrowd struct {
	platform.Adapter
	reads, now, most atomic.Int32
}

func (c *watchedCrowd) AuthoredPostSupport() platform.AuthoredPostSupport {
	return platform.AuthoredPostSupport{Supported: true, MinInterval: time.Minute, ThreadQuiet: time.Minute}
}

func (c *watchedCrowd) ListAuthoredPosts(_ context.Context, _ string, input platform.AuthoredPostRequest) (platform.AuthoredPostPage, error) {
	running := c.now.Add(1)
	defer c.now.Add(-1)
	for most := c.most.Load(); running > most; most = c.most.Load() {
		if c.most.CompareAndSwap(most, running) {
			break
		}
	}
	c.reads.Add(1)
	time.Sleep(20 * time.Millisecond) // the network
	return platform.AuthoredPostPage{Next: input.Position}, nil
}

func (c *watchedCrowd) ReadAuthoredThread(context.Context, string, platform.AuthoredPostRequest, string) (platform.AuthoredPostPage, error) {
	return platform.AuthoredPostPage{}, platform.ErrAuthoredPostGone
}

type statementCount struct{ atomic.Int64 }

func (c *statementCount) BeforeQuery(ctx context.Context, _ *bun.QueryEvent) context.Context {
	return ctx
}
func (c *statementCount) AfterQuery(context.Context, *bun.QueryEvent) { c.Add(1) }

// A thousand watched accounts on ten servers fit into one sweep with a few
// statements each, and no server is asked by everyone at once.
func TestASweepReadsAThousandAccounts(t *testing.T) {
	const accounts, servers = 1000, 10
	w := newCopyWorld(t, "bluesky")
	crowd := &watchedCrowd{Adapter: platform.NewMastodonAdapter("client", "secret", "https://app.example/callback", copyServer)}
	var registry *platform.Registry
	rows, rules := make([]models.SocialAccount, accounts), make([]string, accounts)
	token, err := crypto.NewTokenEncryptor("copy-test-key").Encrypt("provider-token")
	require.NoError(t, err)
	for i := range rows {
		id := fmt.Sprintf("crowd-%04d", i)
		rows[i] = models.SocialAccount{ID: id, WorkspaceID: "workspace-1", Platform: "mastodon", Slug: id, AccountID: id, InstanceURL: fmt.Sprintf("https://server-%d.example", i%servers), AccessTokenEnc: token, IsActive: true}
		rules[i] = id
		if i < servers {
			platformtest.Add(&registry, platform.AccountProviderKey("mastodon", rows[i].InstanceURL, ""), crowd)
		}
	}
	_, err = w.db.NewInsert().Model(&rows).Exec(t.Context())
	require.NoError(t, err)
	tokens := tokenmanager.NewTokenManager(w.db, crypto.NewTokenEncryptor("copy-test-key"))
	tokens.Adapters = registry
	w.service = crossposts.NewService(crossposts.Config{DB: w.db, Adapters: registry, Tokens: tokens, Costs: w.costs, Now: w.now})
	first, err := w.service.Create(t.Context(), "workspace-1", workspaceaccess.ActorFacts{UserID: "user-1"}, crossposts.CrosspostRuleInput{OriginAccountID: rules[0], DestinationAccountIDs: []string{"bluesky"}, Enabled: true})
	require.NoError(t, err)
	_, err = w.db.NewRaw(`INSERT INTO crosspost_rules (id, workspace_id, origin_account_id, enabled, enabled_at, authority)
		SELECT 'rule-' || account.id, rule.workspace_id, account.id, TRUE, rule.enabled_at, rule.authority
		FROM social_accounts AS account, crosspost_rules AS rule WHERE rule.id = ? AND account.platform = 'mastodon' AND account.id <> rule.origin_account_id`, first.ID).Exec(t.Context())
	require.NoError(t, err)
	_, err = w.db.NewRaw(`INSERT INTO crosspost_sources (social_account_id, workspace_id, since, next_check_at)
		SELECT origin_account_id, workspace_id, enabled_at, enabled_at FROM crosspost_rules ON CONFLICT DO NOTHING`).Exec(t.Context())
	require.NoError(t, err)

	statements := &statementCount{}
	w.db.AddQueryHook(statements)
	started := time.Now()
	require.NoError(t, w.service.Sweep(t.Context()))
	took := time.Since(started)
	t.Logf("%d accounts: %d statements, %s, at most %d reads at once", accounts, statements.Load(), took.Round(time.Millisecond), crowd.most.Load())
	require.EqualValues(t, accounts, crowd.reads.Load())
	require.LessOrEqual(t, crowd.most.Load(), int32(8))
	require.Less(t, statements.Load(), int64(8*accounts))
}
