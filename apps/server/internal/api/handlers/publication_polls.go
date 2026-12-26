package handlers

import (
	"encoding/json"

	"github.com/openpost/backend/internal/models"
)

func publicationPollSources(segments []models.PublicationSegment) []map[string]any {
	sources := make([]map[string]any, 0, len(segments))
	for _, segment := range segments {
		var values map[string]any
		_ = json.Unmarshal([]byte(segment.SettingsJSON), &values)
		sources = append(sources, values)
	}
	return sources
}
