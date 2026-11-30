package sqliteimport

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// targetColumn is one PostgreSQL column, typed by its udt_name as read from
// information_schema at import time.
type targetColumn struct {
	Name     string
	Type     string
	Nullable bool
}

// textRepairs counts values that PostgreSQL text cannot hold as stored.
type textRepairs struct {
	NUL         int
	InvalidUTF8 int
}

// timeLayouts are the forms v7 wrote: Bun's SQLite dialect
// ("2006-01-02 15:04:05.999999-07:00"), SQLite CURRENT_TIMESTAMP
// ("2006-01-02 15:04:05"), RFC 3339 strings written by application code, and
// Go's time.String() form, which the pure-Go SQLite driver writes for bound
// time.Time arguments.
var timeLayouts = []string{
	"2006-01-02 15:04:05.999999999Z07:00",
	"2006-01-02T15:04:05.999999999Z07:00",
	"2006-01-02 15:04:05.999999999-07",
	"2006-01-02 15:04:05.999999999 -0700 MST",
	"2006-01-02 15:04:05.999999999 -0700",
	"2006-01-02 15:04:05.999999999",
	"2006-01-02T15:04:05.999999999",
	"2006-01-02 15:04",
	"2006-01-02T15:04",
	"2006-01-02",
}

func parseTimestamp(raw string) (time.Time, error) {
	value := strings.TrimSpace(raw)
	// time.String() appends the monotonic clock reading.
	if index := strings.Index(value, " m="); index >= 0 {
		value = value[:index]
	}
	for _, layout := range timeLayouts {
		if parsed, err := time.Parse(layout, value); err == nil {
			return parsed.UTC(), nil
		}
	}
	return time.Time{}, fmt.Errorf("unrecognized timestamp %q", truncate(raw))
}

func unixTimestamp(value int64) time.Time {
	// The SQLite drivers read integers in time columns as seconds, or as
	// milliseconds beyond ±1e12.
	if value > 1e12 || value < -1e12 {
		return time.UnixMilli(value).UTC()
	}
	return time.Unix(value, 0).UTC()
}

// convert maps one SQLite storage value (nil, int64, float64, string or
// []byte) to the Go value pgx encodes for the target column. Only an untyped
// nil is SQLite NULL: modernc.org/sqlite reads a zero-length BLOB as a nil
// []byte, and pgx would send that as NULL, so it becomes an empty slice here.
func convert(value any, column targetColumn, repairs *textRepairs) (any, error) {
	if value == nil {
		return nil, nil
	}
	if blob, ok := value.([]byte); ok && blob == nil {
		value = []byte{}
	}
	converted, err := convertValue(value, column, repairs)
	if err == nil && converted == nil && !column.Nullable {
		// An empty timestamp has no PostgreSQL value; name the row instead of
		// letting COPY fail on the constraint.
		return nil, fmt.Errorf("empty value %q in a NOT NULL %s column", truncate(asText(value)), column.Type)
	}
	return converted, err
}

func convertValue(value any, column targetColumn, repairs *textRepairs) (any, error) {
	switch column.Type {
	case "bool":
		return toBool(value)
	case "timestamptz", "timestamp", "date":
		switch v := value.(type) {
		case int64:
			return unixTimestamp(v), nil
		case float64:
			return unixTimestamp(int64(v)), nil
		case time.Time:
			return v.UTC(), nil
		}
		text := asText(value)
		if strings.TrimSpace(text) == "" {
			return nil, nil
		}
		return parseTimestamp(text)
	case "bytea":
		if v, ok := value.([]byte); ok {
			return v, nil
		}
		// Appending to an empty slice keeps "" a non-nil, empty bytea.
		return append([]byte{}, asText(value)...), nil
	case "int2", "int4", "int8":
		return toInt(value)
	case "float4", "float8", "numeric":
		return toFloat(value)
	case "json", "jsonb":
		text := cleanText(asText(value), repairs)
		if text == "" {
			return nil, nil
		}
		// Raw bytes pass through pgx unchanged.
		return []byte(text), nil
	default:
		return cleanText(asText(value), repairs), nil
	}
}

func toBool(value any) (any, error) {
	switch v := value.(type) {
	case int64:
		return v != 0, nil
	case float64:
		return v != 0, nil
	case bool:
		return v, nil
	}
	switch strings.ToLower(strings.TrimSpace(asText(value))) {
	case "1", "t", "true", "yes", "on":
		return true, nil
	case "0", "f", "false", "no", "off", "":
		return false, nil
	}
	return nil, fmt.Errorf("unrecognized boolean %q", truncate(asText(value)))
}

func toInt(value any) (any, error) {
	switch v := value.(type) {
	case int64:
		return v, nil
	case float64:
		if v != math.Trunc(v) {
			return nil, fmt.Errorf("non-integer value %v", v)
		}
		return int64(v), nil
	case bool:
		if v {
			return int64(1), nil
		}
		return int64(0), nil
	}
	text := strings.TrimSpace(asText(value))
	parsed, err := strconv.ParseInt(text, 10, 64)
	if err != nil {
		return nil, fmt.Errorf("unrecognized integer %q", truncate(text))
	}
	return parsed, nil
}

func toFloat(value any) (any, error) {
	switch v := value.(type) {
	case int64:
		return float64(v), nil
	case float64:
		return v, nil
	}
	text := strings.TrimSpace(asText(value))
	parsed, err := strconv.ParseFloat(text, 64)
	if err != nil {
		return nil, fmt.Errorf("unrecognized number %q", truncate(text))
	}
	return parsed, nil
}

func asText(value any) string {
	switch v := value.(type) {
	case string:
		return v
	case []byte:
		return string(v)
	case int64:
		return strconv.FormatInt(v, 10)
	case float64:
		return strconv.FormatFloat(v, 'f', -1, 64)
	case bool:
		return strconv.FormatBool(v)
	case time.Time:
		return v.UTC().Format(time.RFC3339Nano)
	}
	return fmt.Sprint(value)
}

// cleanText removes what PostgreSQL text rejects. SQLite accepts NUL bytes and
// invalid UTF-8 in TEXT; PostgreSQL does not.
func cleanText(text string, repairs *textRepairs) string {
	if strings.IndexByte(text, 0) >= 0 {
		repairs.NUL++
		text = strings.ReplaceAll(text, "\x00", "")
	}
	if !utf8.ValidString(text) {
		repairs.InvalidUTF8++
		text = strings.ToValidUTF8(text, "�")
	}
	return text
}

func truncate(text string) string {
	if len(text) > 64 {
		return text[:64] + "..."
	}
	return text
}
