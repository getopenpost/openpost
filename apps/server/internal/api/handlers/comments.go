package handlers

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"slices"
	"strings"

	"github.com/danielgtaylor/huma/v2"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	engagementservice "github.com/openpost/backend/internal/services/engagement"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/textutil"
	"github.com/uptrace/bun"
)

const (
	renditionCommentsPath = "/renditions/{id}/comments"
	commentReplyPath      = "/comments/{id}/reply"
	commentHidePath       = "/comments/{id}/hide"
	commentPathByID       = "/comments/{id}"
)

type CommentFeatureGate interface {
	IsEffectiveEnabled(ctx context.Context, accountID, feature string) (bool, error)
}

type CommentHandler struct {
	db                 *bun.DB
	auth               middleware.Authenticator
	providers          *platform.Registry
	connectionFeatures platform.FeatureResolver
	encryptor          *servicecrypto.TokenEncryptor
	tokenSource        AccessTokenSource
	featureGate        CommentFeatureGate
}

func NewCommentHandler(db *bun.DB, authenticator middleware.Authenticator, providers *platform.Registry, encryptor *servicecrypto.TokenEncryptor) *CommentHandler {
	return &CommentHandler{db: db, auth: authenticator, providers: providers, encryptor: encryptor}
}

func (h *CommentHandler) SetConnectionFeatures(resolver platform.FeatureResolver) {
	h.connectionFeatures = resolver
}

func (h *CommentHandler) SetFeatureGate(g CommentFeatureGate) {
	h.featureGate = g
}

func (h *CommentHandler) SetTokenSource(source AccessTokenSource) {
	h.tokenSource = source
}

type ListRenditionCommentsInput struct {
	PathID string `path:"id" doc:"Rendition ID"`
}

type CommentActionInput struct {
	PathID string `path:"id" doc:"Opaque OpenPost comment ID"`
}

type CommentReplyInput struct {
	PathID string `path:"id" doc:"Opaque OpenPost comment ID"`
	Body   struct {
		Body string `json:"body" doc:"Reply body"`
	}
}

type CommentResponse struct {
	ID                string `json:"id"`
	RenditionID       string `json:"rendition_id"`
	ProviderCommentID string `json:"provider_comment_id"`
	AuthorID          string `json:"author_id,omitempty"`
	AuthorName        string `json:"author_name,omitempty"`
	AuthorAvatarURL   string `json:"author_avatar_url,omitempty"`
	Text              string `json:"text"`
	CreatedAt         string `json:"created_at,omitempty"`
	Hidden            bool   `json:"hidden"`
	CanReply          bool   `json:"can_reply"`
	CanHide           bool   `json:"can_hide"`
	CanDelete         bool   `json:"can_delete"`
}

type CommentListResponse struct {
	Comments []CommentResponse `json:"comments"`
}

type CommentListOutput struct {
	Body CommentListResponse
}

type CommentActionOutput struct {
	Body struct {
		Message string `json:"message"`
		ID      string `json:"id,omitempty"`
	}
}

type commentReference struct {
	RenditionID       string `json:"rendition_id"`
	ProviderCommentID string `json:"provider_comment_id"`
}

func (h *CommentHandler) RegisterRoutes(api huma.API) {
	h.listRenditionComments(api)
	h.replyToComment(api)
	h.hideComment(api)
	h.deleteComment(api)
}

func (h *CommentHandler) listRenditionComments(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "list-rendition-comments",
		Method:      http.MethodGet,
		Path:        renditionCommentsPath,
		Summary:     "List comments for a published rendition",
		Tags:        []string{tagPublications},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 404, 409, 424, 429, 501, 502},
	}, func(ctx context.Context, input *ListRenditionCommentsInput) (*CommentListOutput, error) {
		rendition, _, account, err := h.loadCommentContext(ctx, input.PathID, middleware.GetUserID(ctx))
		if err != nil {
			return nil, err
		}
		if h.featureGate != nil {
			enabled, gateErr := h.featureGate.IsEffectiveEnabled(ctx, account.ID, "engagement")
			if gateErr != nil || !enabled {
				return nil, huma.Error403Forbidden(engagementservice.ErrEngagementOff.Error())
			}
		}
		commenter, accessToken, err := h.commentAdapter(ctx, account)
		if err != nil {
			return nil, err
		}
		if strings.TrimSpace(rendition.ExternalID) == "" {
			return nil, huma.Error400BadRequest("rendition has no provider post ID")
		}
		commentPostID := rendition.ExternalID
		if account.Platform == "tiktok" {
			resolvedPostID, awaitingVideoID := platform.ResolveTikTokCommentPostID(rendition.ExternalID, string(rendition.ExternalURL))
			if awaitingVideoID {
				return nil, huma.NewError(http.StatusConflict, "TikTok has not assigned a video ID to this post yet")
			}
			commentPostID = resolvedPostID
		}
		comments, err := commenter.ListComments(ctx, accessToken, account.AccountID, commentPostID)
		if err != nil && (!errors.Is(err, platform.ErrCommentThreadTruncated) || len(comments) == 0) {
			return nil, commentProviderError(ctx, *account, err)
		}
		nameCommentAuthors(ctx, commenter, accessToken, comments)
		out := CommentListResponse{Comments: make([]CommentResponse, 0, len(comments))}
		for _, comment := range comments {
			ref, err := encodeCommentReference(commentReference{RenditionID: rendition.ID, ProviderCommentID: comment.ID})
			if err != nil {
				return nil, huma.Error500InternalServerError("failed to encode comment ID")
			}
			out.Comments = append(out.Comments, commentResponse(rendition.ID, ref, comment))
		}
		return &CommentListOutput{Body: out}, nil
	})
}

func (h *CommentHandler) replyToComment(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "reply-to-comment",
		Method:      http.MethodPost,
		Path:        commentReplyPath,
		Summary:     "Reply to a provider comment",
		Tags:        []string{tagPublications},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 404, 501},
	}, func(ctx context.Context, input *CommentReplyInput) (*CommentActionOutput, error) {
		ref, err := decodeCommentReference(input.PathID)
		if err != nil {
			return nil, huma.Error400BadRequest("invalid comment ID")
		}
		if strings.TrimSpace(input.Body.Body) == "" {
			return nil, huma.Error400BadRequest("reply body is required")
		}
		rendition, publication, account, err := h.loadCommentContext(ctx, ref.RenditionID, middleware.GetUserID(ctx))
		if err != nil {
			return nil, err
		}
		if h.featureGate != nil {
			enabled, gateErr := h.featureGate.IsEffectiveEnabled(ctx, account.ID, "engagement")
			if gateErr != nil || !enabled {
				return nil, huma.Error403Forbidden(engagementservice.ErrEngagementOff.Error())
			}
		}
		if err := requireWorkspaceLevel(ctx, h.db, publication.WorkspaceID, middleware.GetUserID(ctx), workspaceaccess.LevelEdit); err != nil {
			return nil, err
		}
		if _, err := h.commentProvider(ctx, account); err != nil {
			return nil, err
		}
		jobID, err := engagementservice.QueueProviderCommentAction(ctx, h.db, h.featureGate, engagementservice.ProviderCommentActionInput{
			Actor:       workspaceActor(ctx, middleware.GetUserID(ctx)),
			WorkspaceID: publication.WorkspaceID, PublicationID: publication.ID,
			RenditionID: rendition.ID, SocialAccountID: account.ID,
			ProviderCommentID: ref.ProviderCommentID, Action: "reply",
			Message: input.Body.Body,
		})
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to queue comment reply")
		}
		return commentActionMessage("comment reply queued", jobID), nil
	})
}

func (h *CommentHandler) hideComment(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "hide-comment",
		Method:      http.MethodPost,
		Path:        commentHidePath,
		Summary:     "Hide a provider comment",
		Tags:        []string{tagPublications},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 404, 501},
	}, func(ctx context.Context, input *CommentActionInput) (*CommentActionOutput, error) {
		ref, err := decodeCommentReference(input.PathID)
		if err != nil {
			return nil, huma.Error400BadRequest("invalid comment ID")
		}
		rendition, publication, account, err := h.loadCommentContext(ctx, ref.RenditionID, middleware.GetUserID(ctx))
		if err != nil {
			return nil, err
		}
		if h.featureGate != nil {
			enabled, gateErr := h.featureGate.IsEffectiveEnabled(ctx, account.ID, "engagement")
			if gateErr != nil || !enabled {
				return nil, huma.Error403Forbidden(engagementservice.ErrEngagementOff.Error())
			}
		}
		if err := requireWorkspaceLevel(ctx, h.db, publication.WorkspaceID, middleware.GetUserID(ctx), workspaceaccess.LevelEdit); err != nil {
			return nil, err
		}
		if _, err := h.commentProvider(ctx, account); err != nil {
			return nil, err
		}
		jobID, err := engagementservice.QueueProviderCommentAction(ctx, h.db, h.featureGate, engagementservice.ProviderCommentActionInput{
			Actor:       workspaceActor(ctx, middleware.GetUserID(ctx)),
			WorkspaceID: publication.WorkspaceID, PublicationID: publication.ID,
			RenditionID: rendition.ID, SocialAccountID: account.ID,
			ProviderCommentID: ref.ProviderCommentID, Action: "hide",
		})
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to queue comment hide")
		}
		return commentActionMessage("comment hide queued", jobID), nil
	})
}

func (h *CommentHandler) deleteComment(api huma.API) {
	huma.Register(api, huma.Operation{
		OperationID: "delete-comment",
		Method:      http.MethodDelete,
		Path:        commentPathByID,
		Summary:     "Delete a provider comment",
		Tags:        []string{tagPublications},
		Middlewares: huma.Middlewares{middleware.AuthMiddleware(api, h.auth)},
		Errors:      []int{400, 403, 404, 501},
	}, func(ctx context.Context, input *CommentActionInput) (*CommentActionOutput, error) {
		ref, err := decodeCommentReference(input.PathID)
		if err != nil {
			return nil, huma.Error400BadRequest("invalid comment ID")
		}
		rendition, publication, account, err := h.loadCommentContext(ctx, ref.RenditionID, middleware.GetUserID(ctx))
		if err != nil {
			return nil, err
		}
		if h.featureGate != nil {
			enabled, gateErr := h.featureGate.IsEffectiveEnabled(ctx, account.ID, "engagement")
			if gateErr != nil || !enabled {
				return nil, huma.Error403Forbidden(engagementservice.ErrEngagementOff.Error())
			}
		}
		if err := requireWorkspaceLevel(ctx, h.db, publication.WorkspaceID, middleware.GetUserID(ctx), workspaceaccess.LevelEdit); err != nil {
			return nil, err
		}
		if _, err := h.commentProvider(ctx, account); err != nil {
			return nil, err
		}
		jobID, err := engagementservice.QueueProviderCommentAction(ctx, h.db, h.featureGate, engagementservice.ProviderCommentActionInput{
			Actor:       workspaceActor(ctx, middleware.GetUserID(ctx)),
			WorkspaceID: publication.WorkspaceID, PublicationID: publication.ID,
			RenditionID: rendition.ID, SocialAccountID: account.ID,
			ProviderCommentID: ref.ProviderCommentID, Action: "delete",
		})
		if err != nil {
			return nil, huma.Error500InternalServerError("failed to queue comment delete")
		}
		return commentActionMessage("comment delete queued", jobID), nil
	})
}

func (h *CommentHandler) loadCommentContext(ctx context.Context, renditionID, userID string) (*models.Rendition, *models.Publication, *models.SocialAccount, error) {
	var rendition models.Rendition
	if err := h.db.NewSelect().Model(&rendition).Where("id = ?", renditionID).Scan(ctx); err != nil {
		return nil, nil, nil, huma.Error404NotFound("rendition not found")
	}
	var publication models.Publication
	if err := h.db.NewSelect().Model(&publication).Where("id = ?", rendition.PublicationID).Scan(ctx); err != nil {
		return nil, nil, nil, huma.Error404NotFound("publication not found")
	}
	if err := requireWorkspaceLevel(ctx, h.db, publication.WorkspaceID, userID, workspaceaccess.LevelRead); err != nil {
		return nil, nil, nil, err
	}
	var account models.SocialAccount
	if err := requestAccounts(ctx, h.db, &account).Where("id = ? AND workspace_id = ? AND is_active = ?", rendition.SocialAccountID, publication.WorkspaceID, true).Scan(ctx); err != nil {
		return nil, nil, nil, huma.Error404NotFound("social account not found")
	}
	return &rendition, &publication, &account, nil
}

func (h *CommentHandler) commentAdapter(ctx context.Context, account *models.SocialAccount) (platform.CommentAdapter, string, error) {
	commenter, err := h.commentProvider(ctx, account)
	if err != nil {
		return nil, "", err
	}
	if !commentAdapterNeedsToken(account, commenter) {
		return commenter, "", nil
	}
	if h.tokenSource != nil {
		token, err := h.tokenSource.GetValidAccessToken(ctx, account.ID)
		if err != nil {
			return nil, "", accountCall(*account, doingComments).signInFailed(ctx, err)
		}
		return commenter, token, nil
	}
	if h.encryptor == nil {
		return nil, "", huma.Error500InternalServerError("comment provider tokens are unavailable")
	}
	token, err := h.encryptor.Decrypt(account.AccessTokenEnc)
	if err != nil {
		return nil, "", huma.Error500InternalServerError("failed to decrypt account token")
	}
	return commenter, token, nil
}

func (h *CommentHandler) commentProvider(ctx context.Context, account *models.SocialAccount) (platform.CommentAdapter, error) {
	commenter, ok := resolveAccountCommentProvider(ctx, h.db, account, h.connectionFeatures, h.providers)
	if !ok {
		return nil, huma.NewError(http.StatusNotImplemented, fmt.Sprintf("comments are not supported for %s", account.Platform))
	}
	return commenter, nil
}

func resolveAccountCommentProvider(
	ctx context.Context, db *bun.DB,
	account *models.SocialAccount,
	connectionFeatures platform.FeatureResolver,
	providers *platform.Registry,
) (platform.CommentAdapter, bool) {
	if account == nil {
		return nil, false
	}
	if account.PublishingConnectionID != "" {
		features := connectionFeatures.For(*account)
		if features == nil {
			return nil, false
		}
		if engagement, ok := features.(platform.EngagementAdapter); ok && !engagement.EngagementSupport().Enabled {
			return nil, false
		}
		commenter, ok := features.(platform.CommentAdapter)
		return commenter, ok && commenter != nil
	}
	provider := providers.ForAccount(ctx, db, *account)
	commenter, ok := provider.(platform.CommentAdapter)
	return commenter, ok && commenter != nil
}

func commentAdapterNeedsToken(account *models.SocialAccount, commenter platform.CommentAdapter) bool {
	if account == nil || account.PublishingConnectionID == "" {
		return true
	}
	if consumer, ok := commenter.(interface{ UsesProviderToken() bool }); ok {
		return consumer.UsesProviderToken()
	}
	return false
}

// nameCommentAuthors fills in who wrote, for networks that list comments
// without names. The comments are worth showing without them too.
func nameCommentAuthors(ctx context.Context, commenter platform.CommentAdapter, accessToken string, comments []platform.Comment) {
	reader, ok := commenter.(platform.PeopleReader)
	if !ok {
		return
	}
	var ids []string
	for _, comment := range comments {
		if comment.AuthorName == "" && comment.AuthorID != "" {
			ids = append(ids, comment.AuthorID)
		}
	}
	if len(ids) == 0 {
		return
	}
	slices.Sort(ids)
	people, err := reader.ReadPeople(ctx, accessToken, slices.Compact(ids))
	if err != nil {
		log.Printf("comments: people without a name: %s", platform.ProviderErrorDiagnostic(err))
	}
	for index, comment := range comments {
		if person, found := people[comment.AuthorID]; found && comment.AuthorName == "" {
			comments[index].AuthorName, comments[index].AuthorHandle, comments[index].AuthorAvatarURL = person.Name, person.Handle, person.AvatarURL
		}
	}
}

func commentResponse(renditionID, encodedID string, comment platform.Comment) CommentResponse {
	return CommentResponse{
		ID:                encodedID,
		RenditionID:       renditionID,
		ProviderCommentID: comment.ID,
		AuthorID:          comment.AuthorID,
		AuthorName:        textutil.FirstNonEmpty(comment.AuthorName, comment.AuthorHandle),
		AuthorAvatarURL:   comment.AuthorAvatarURL,
		Text:              comment.Text,
		CreatedAt:         comment.CreatedAt,
		Hidden:            comment.Hidden,
		CanReply:          comment.CanReply,
		CanHide:           comment.CanHide,
		CanDelete:         comment.CanDelete,
	}
}

func commentActionMessage(message, id string) *CommentActionOutput {
	out := &CommentActionOutput{}
	out.Body.Message = message
	out.Body.ID = id
	return out
}

const doingComments = "load the comments"

func commentProviderError(ctx context.Context, account models.SocialAccount, err error) error {
	if errors.Is(err, platform.ErrUnsupportedCommentAction) {
		return huma.NewError(http.StatusNotImplemented, fmt.Sprintf("comments are not supported for %s", account.Platform))
	}
	call := accountCall(account, doingComments)
	call.missing = "The post may have been deleted there."
	return call.failed(ctx, err)
}

func encodeCommentReference(ref commentReference) (string, error) {
	if strings.TrimSpace(ref.RenditionID) == "" || strings.TrimSpace(ref.ProviderCommentID) == "" {
		return "", fmt.Errorf("comment reference requires rendition and provider comment IDs")
	}
	data, err := json.Marshal(ref)
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(data), nil
}

func decodeCommentReference(encoded string) (commentReference, error) {
	var ref commentReference
	data, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		return ref, err
	}
	if err := json.Unmarshal(data, &ref); err != nil {
		return ref, err
	}
	if strings.TrimSpace(ref.RenditionID) == "" || strings.TrimSpace(ref.ProviderCommentID) == "" {
		return ref, fmt.Errorf("comment reference requires rendition and provider comment IDs")
	}
	return ref, nil
}
