package handlers

import (
	"os"
	"testing"

	"github.com/openpost/backend/internal/imageprepare"
)

func TestMain(m *testing.M) {
	if handled, err := imageprepare.RunWorker(os.Args[1:], os.Stdin, os.Stdout); handled {
		if err != nil {
			os.Exit(1)
		}
		return
	}
	InstallProblemDetails()
	os.Exit(m.Run())
}
