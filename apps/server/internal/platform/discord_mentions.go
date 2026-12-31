package platform

import (
	"context"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/textutil"
)

const discordMentionLookupLimit = 20

// LookupMentions offers the server's roles, members and @everyone/@here as
// composer mentions. Server-level permissions decide what is offered; the
// channel's overrides are checked again before delivery.
func (d *DiscordBotAdapter) LookupMentions(ctx context.Context, credential, query string) ([]MentionCandidate, error) {
	guildID, err := discordGuildIDFromCredential(credential)
	if err != nil {
		return nil, err
	}
	query = strings.ToLower(strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(query), "@")))
	permissionContext, err := d.permissionContext(ctx, guildID)
	if err != nil {
		return nil, err
	}
	permissions := discordBasePermissions(permissionContext.guild, permissionContext.bot)
	canMentionEveryone := permissions&(discordPermissionMentionEveryone|discordPermissionAdministrator) != 0
	result := discordEveryoneCandidates(guildID, query, canMentionEveryone)
	result = append(result, discordRoleCandidates(permissionContext.guild, query, canMentionEveryone)...)
	if utf8.RuneCountInString(query) >= 2 && len(result) < discordMentionLookupLimit {
		members, err := d.lookupDiscordMemberMentions(ctx, guildID, query, discordMentionLookupLimit-len(result))
		if err != nil {
			return nil, err
		}
		result = append(result, members...)
	}
	if len(result) > discordMentionLookupLimit {
		result = result[:discordMentionLookupLimit]
	}
	return result, nil
}

func discordEveryoneCandidates(guildID, query string, canMentionEveryone bool) []MentionCandidate {
	result := []MentionCandidate{}
	if !canMentionEveryone {
		return result
	}
	for _, id := range []string{"everyone", "here"} {
		if strings.HasPrefix(id, query) {
			result = append(result, MentionCandidate{Label: "@" + id, Detail: discordEveryoneDetail(id), Target: posttext.MentionTarget{Provider: "discord", Kind: "everyone", ID: id, Authority: guildID}})
		}
	}
	return result
}

// discordRoleCandidates lists pingable roles: mentionable ones, or every role
// when the bot may mention everyone. Integration-managed roles are omitted.
func discordRoleCandidates(guild discordGuild, query string, canMentionEveryone bool) []MentionCandidate {
	roles := []MentionCandidate{}
	for _, role := range guild.Roles {
		if role.ID == guild.ID || role.Managed || (!role.Mentionable && !canMentionEveryone) {
			continue
		}
		if query != "" && !strings.Contains(strings.ToLower(role.Name), query) {
			continue
		}
		if candidate, ok := discordMentionCandidate("@"+role.Name, "Role", "role", role.ID); ok {
			roles = append(roles, candidate)
		}
	}
	sort.SliceStable(roles, func(i, j int) bool { return strings.ToLower(roles[i].Label) < strings.ToLower(roles[j].Label) })
	return roles
}

func discordEveryoneDetail(id string) string {
	if id == "here" {
		return "Everyone online in the channel"
	}
	return "Everyone in the channel"
}

func (d *DiscordBotAdapter) lookupDiscordMemberMentions(ctx context.Context, guildID, query string, limit int) ([]MentionCandidate, error) {
	approved, err := d.memberSearchApproved(ctx)
	if err != nil || !approved {
		return nil, err
	}
	var members []discordGuildMember
	path := "/guilds/" + url.PathEscape(guildID) + "/members/search?query=" + url.QueryEscape(query) + "&limit=" + strconv.Itoa(limit)
	if err := d.discordGetJSON(ctx, path, "Bot "+d.botToken, &members); err != nil {
		return nil, normalizeDiscordMentionPermissionError(err)
	}
	result := make([]MentionCandidate, 0, len(members))
	for _, member := range members {
		if member.User.ID == "" {
			continue
		}
		name := textutil.FirstNonEmpty(member.Nick, member.User.GlobalName, member.User.Username)
		if name == "" {
			continue
		}
		if candidate, ok := discordMentionCandidate("@"+name, member.User.Username, "person", member.User.ID); ok {
			result = append(result, candidate)
		}
	}
	return result, nil
}

func discordMentionCandidate(label, detail, kind, id string) (MentionCandidate, bool) {
	target := posttext.MentionTarget{Provider: "discord", Kind: kind, ID: id}
	metadata := &posttext.Mentions{Version: 1, Spans: []posttext.MentionSpan{{Start: 0, End: len(label), Text: label, Target: target}}}
	if posttext.ValidateDestination(label, "discord", "", metadata) != nil || posttext.RequireTrimmed(metadata) != nil {
		return MentionCandidate{}, false
	}
	return MentionCandidate{Label: label, Detail: detail, Target: target}, true
}

// ValidateMentionTargets checks every selected mention against the server and
// channel before any part of the post is written.
func (d *DiscordBotAdapter) ValidateMentionTargets(ctx context.Context, credential string, req *PublishRequest) error {
	guildID, err := discordGuildIDFromCredential(credential)
	if err != nil {
		return err
	}
	_, selected, err := encodeDiscordMentions(req.Content, guildID, req.Settings)
	if err != nil || selected.empty() {
		return err
	}
	permissionContext, err := d.permissionContext(ctx, guildID)
	if err != nil {
		return err
	}
	channelPermissions, permitted := permissionContext.channelPermissions(strings.TrimSpace(stringSetting(req.Settings, "channel_id")))
	if !permitted {
		return &HTTPError{StatusCode: http.StatusForbidden, Code: discordChannelPermissionLostCode}
	}
	return d.validateDiscordMentionAllowance(ctx, permissionContext, channelPermissions, selected)
}

// Discord applies allowed_mentions to the whole message. Break native tokens in
// literal text when a picker selection would otherwise authorize them as well.
var discordLiteralMention = regexp.MustCompile(`@everyone|@here|<@[!&]?[0-9]+>`)

func (a discordMentionAllowance) includesToken(token string) bool {
	if token[0] == '@' {
		return a.everyone
	}
	id := token[2 : len(token)-1]
	if strings.HasPrefix(id, "&") {
		return slices.Contains(a.roles, id[1:])
	}
	return slices.Contains(a.users, strings.TrimPrefix(id, "!"))
}

func encodeDiscordMentions(content, guildID string, settings map[string]any) (string, discordMentionAllowance, error) {
	legacy, err := discordLegacyMentionAllowance(settings)
	if err != nil {
		return "", discordMentionAllowance{}, err
	}
	projection, err := posttext.ReadProjection(content, "discord", guildID, settings)
	if err != nil {
		return "", discordMentionAllowance{}, &HTTPError{StatusCode: http.StatusBadRequest, Code: "discord_mentions_invalid"}
	}
	if projection == nil || len(projection.Spans) == 0 {
		return content, legacy, nil
	}
	var selected discordMentionAllowance
	for _, span := range projection.Spans {
		switch span.Target.Kind {
		case "role":
			selected.roles = append(selected.roles, span.Target.ID)
		case "person":
			selected.users = append(selected.users, span.Target.ID)
		case "everyone":
			selected.everyone = true
		}
	}
	var output strings.Builder
	writeLiteral := func(text string) {
		output.WriteString(discordLiteralMention.ReplaceAllStringFunc(text, func(token string) string {
			if selected.includesToken(token) && !legacy.includesToken(token) {
				return strings.Replace(token, "@", "@\u200b", 1)
			}
			return token
		}))
	}
	previous := 0
	for _, span := range projection.Spans {
		writeLiteral(content[previous:span.Start])
		switch span.Target.Kind {
		case "role":
			output.WriteString("<@&" + span.Target.ID + ">")
		case "person":
			output.WriteString("<@" + span.Target.ID + ">")
		case "everyone":
			output.WriteString("@" + span.Target.ID)
		}
		previous = span.End
	}
	writeLiteral(content[previous:])
	return output.String(), legacy.union(selected), nil
}

func (a discordMentionAllowance) empty() bool {
	return !a.everyone && len(a.users) == 0 && len(a.roles) == 0
}

func (a discordMentionAllowance) union(other discordMentionAllowance) discordMentionAllowance {
	return discordMentionAllowance{
		everyone: a.everyone || other.everyone,
		users:    uniqueDiscordIDs(append(append([]string{}, a.users...), other.users...)),
		roles:    uniqueDiscordIDs(append(append([]string{}, a.roles...), other.roles...)),
	}
}

func (d *DiscordBotAdapter) validateDiscordMentionAllowance(ctx context.Context, permissionContext discordPermissionContext, channelPermissions uint64, allowance discordMentionAllowance) error {
	if allowance.everyone && channelPermissions&discordPermissionMentionEveryone == 0 {
		return &HTTPError{StatusCode: http.StatusForbidden, Code: discordMentionPermissionLostCode}
	}
	if len(allowance.users) > 100 || len(allowance.roles) > 100 {
		return &HTTPError{StatusCode: http.StatusBadRequest, Code: "discord_mentions_limit"}
	}
	if err := d.validateDiscordMemberMentions(ctx, permissionContext.guild.ID, allowance.users); err != nil {
		return err
	}
	return validateDiscordRoleMentions(permissionContext.guild, channelPermissions, allowance.roles)
}
