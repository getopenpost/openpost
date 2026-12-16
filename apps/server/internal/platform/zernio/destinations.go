package zernio

import (
	"context"
	"net/url"
	"regexp"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/textutil"
)

var pinterestBoardID = regexp.MustCompile(`^[0-9]{1,32}$`)

// ListDestinationOptions serves the Pinterest board picker. Zernio has no
// board search, so the options handler filters and pages this bounded list.
func (p *publisher) ListDestinationOptions(ctx context.Context, _ string, _ platform.DestinationOptionsInput) (map[string][]platform.DestinationOption, error) {
	if p.network != capabilities.ProviderPinterest {
		return nil, nil
	}
	if !identifier.MatchString(p.destination) {
		return nil, errUnsupported
	}
	var boards []platform.DestinationOption
	q := url.Values{"limit": {"100"}}
	for range 10 {
		var page struct {
			Data []struct {
				ID, Name, Kind string
			}
			Pagination *pagination
		}
		err := p.client.get(ctx, p.key, "/accounts/"+p.destination+"/destinations?"+q.Encode(), &page)
		if err != nil {
			p.checkAuthorization(ctx, err)
			return nil, err
		}
		if page.Data == nil || page.Pagination == nil || !page.Pagination.valid(q.Get("cursor")) {
			return nil, errResponse
		}
		for _, board := range page.Data {
			if board.Kind != "board" || !pinterestBoardID.MatchString(board.ID) || reflectsKey(p.key, board.Name) {
				return nil, errResponse
			}
			boards = append(boards, platform.DestinationOption{Value: board.ID, Label: textutil.FirstNonEmpty(board.Name, board.ID)})
		}
		if !page.Pagination.HasMore {
			return map[string][]platform.DestinationOption{"pinterest_boards": boards}, nil
		}
		q.Set("cursor", page.Pagination.NextCursor)
	}
	return nil, errResponse
}
