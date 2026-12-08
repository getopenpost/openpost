package settingx

import (
	"encoding/json"
	"fmt"
	"log"
	"strings"
)

// DecodePersisted accepts absent settings and JSON null as unset. It never
// returns partially decoded settings after a malformed value.
func DecodePersisted[V any](raw, field string) (map[string]V, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	var settings map[string]V
	if err := json.Unmarshal([]byte(raw), &settings); err != nil {
		return nil, fmt.Errorf("decode persisted %s: %w", field, err)
	}
	return settings, nil
}

// ReadPersisted is for projections that cannot return an error to the caller.
func ReadPersisted[V any](raw, field string) map[string]V {
	settings, err := DecodePersisted[V](raw, field)
	if err != nil {
		log.Print(err)
	}
	return settings
}

// ReadPersistedStrings decodes a JSON object and returns only its string-valued
// entries so non-string siblings (for example booleans or arrays in
// capability_state_json) never discard valid string fields.
func ReadPersistedStrings(raw, field string) map[string]string {
	values := ReadPersisted[any](raw, field)
	if len(values) == 0 {
		return nil
	}
	result := make(map[string]string, len(values))
	for key, value := range values {
		if text, ok := value.(string); ok {
			result[key] = text
		}
	}
	return result
}
