package providerlimits

import "strings"

const linkedInDefaultPollDuration = "ONE_DAY"

var linkedInPollDurations = [...]struct {
	seconds  int
	duration string
	alias    string
}{
	{86400, linkedInDefaultPollDuration, ""},
	{259200, "THREE_DAYS", ""},
	{604800, "SEVEN_DAYS", "ONE_WEEK"},
	{1209600, "FOURTEEN_DAYS", "TWO_WEEKS"},
}

func LinkedInPollDurationOptions() []string {
	options := make([]string, 0, len(linkedInPollDurations)*2)
	for _, item := range linkedInPollDurations {
		options = append(options, item.duration)
	}
	for _, item := range linkedInPollDurations {
		if item.alias != "" {
			options = append(options, item.alias)
		}
	}
	return options
}

func LinkedInPollDurationForSeconds(seconds int) string {
	for _, item := range linkedInPollDurations {
		if item.seconds == seconds {
			return item.duration
		}
	}
	return ""
}

func NormalizeLinkedInPollDuration(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return linkedInDefaultPollDuration
	}
	for _, item := range linkedInPollDurations {
		if value == item.alias {
			return item.duration
		}
	}
	return value
}
