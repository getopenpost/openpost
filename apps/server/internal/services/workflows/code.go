package workflows

import (
	"context"
	"errors"

	"github.com/openpost/backend/internal/bytebudget"
	"github.com/openpost/backend/internal/workflowcode"
)

func executeCode(ctx context.Context, code string, input any) (map[string]any, error) {
	value, err := workflowcode.Evaluate(ctx, code, input)
	if err != nil {
		if errors.Is(err, bytebudget.ErrExceeded) {
			return nil, newSizeLimitError(err.Error(), err)
		}
		return nil, err
	}
	return map[string]any{"data": value}, nil
}
