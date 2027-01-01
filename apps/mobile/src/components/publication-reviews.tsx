import { memo, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  appBootstrapQueryOptions,
  publicationReviewKeys,
  publicationReviewsQueryOptions,
  type PublicationReview,
} from "@openpost/query-catalog";
import type { Publication } from "@/lib/query-cache";
import { invalidatePublicationData } from "@/lib/query-cache";
import { api, errorMessage } from "@/lib/api/client";
import { getWorkspaceId } from "@/lib/api/token-store";
import { readAppBootstrap } from "@/lib/app-bootstrap";
import { getServer } from "@/lib/server";
import { mobileQueryAPI } from "@/lib/query-api";
import { useAccounts, useWorkspaceCapabilities } from "@/lib/queries";
import {
  captureWorkspaceQueryScope,
  requireCurrentQuerySession,
  workspaceQueryScopeIsCurrent,
} from "@/lib/query-session";
import { formatDateTime, platformLabel } from "@/lib/format";
import { usePendingAction } from "@/lib/use-pending-action";
import { useNativeTheme } from "@/theme";
import { BodyText, Button, SectionHeader, TextField } from "./ui";
import { QueryNotice } from "./query-state";
import { ReviewAttachment } from "./review-attachment";

function reviewHeadline(review: PublicationReview) {
  const name = review.link_id ? review.decided_by_name || "Your client" : "";
  if (review.decision === "approved")
    return name ? `Approved by ${name}, through a link` : "Client approved";
  if (review.decision === "changes_requested")
    return name ? `${name} asked for a change, through a link` : "Changes requested";
  return "Awaiting client review";
}

export function PublicationReviews({ publication }: { publication: Publication }) {
  const { colors, spacing } = useNativeTheme().manifest;
  const strong = { color: colors.onSurface };
  const workspace = useWorkspaceCapabilities();
  const queryClient = useQueryClient();
  const reviews = useQuery(
    publicationReviewsQueryOptions(
      { list: mobileQueryAPI.listPublicationReviews },
      publication.workspace_id,
      publication.id,
    ),
  );
  const bootstrap = useQuery(
    appBootstrapQueryOptions(
      {
        getAppBootstrap: (preferred, signal) => {
          const server = getServer();
          if (!server) throw new Error("No server selected");
          return readAppBootstrap(server.baseUrl, preferred, signal);
        },
      },
      publication.workspace_id,
    ),
  );
  const [expanded, setExpanded] = useState<string | null>(null);
  const latest = reviews.data?.[0];
  const version = latest && `${latest.id}:${latest.epoch}`;
  const [note, setNote] = useState({ version, text: "" });
  const feedback = note.version === version ? note.text : "";
  const { pending: busy, run } = usePendingAction();
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const canDecide = Boolean(
    workspace?.can_approve &&
    workspace.id === publication.workspace_id &&
    latest?.current &&
    !latest.decision &&
    latest.reviewer_id === bootstrap.data?.user?.id &&
    publication.review_state === "pending",
  );
  async function decide(decision: "approved" | "changes_requested") {
    if (!latest || !canDecide || busy || (decision === "changes_requested" && !feedback.trim()))
      return;
    const scope = captureWorkspaceQueryScope(publication.workspace_id);
    const current = () => mounted.current && workspaceQueryScopeIsCurrent(scope, getWorkspaceId());
    if (!current()) return;
    setError("");
    try {
      requireCurrentQuerySession(scope);
      const result = await api().PUT("/publications/{id}/reviews/{review_id}", {
        params: { path: { id: publication.id, review_id: latest.id } },
        body: { expected_epoch: latest.epoch, decision, feedback },
      });
      if (result.error)
        throw new Error(errorMessage(result.response, "Could not save the review", result.error));
      if (!current()) return;
      setNote({ version, text: "" });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: publicationReviewKeys.list(publication.workspace_id, publication.id),
        }),
        invalidatePublicationData(queryClient, {
          workspaceId: publication.workspace_id,
          publicationId: publication.id,
          activities: ["draft", "scheduled", "published", "failed"],
          calendar: true,
        }),
      ]);
    } catch (cause) {
      if (current()) setError(cause instanceof Error ? cause.message : "Could not save the review");
    }
  }
  return (
    <View style={{ gap: spacing.small }}>
      <SectionHeader label="Client review" />
      {reviews.isPending ? (
        <BodyText accessibilityRole="progressbar">Loading reviews…</BodyText>
      ) : null}
      {bootstrap.error ? (
        <QueryNotice
          message="Could not check review permissions"
          retry={() => void bootstrap.refetch()}
        />
      ) : null}
      {reviews.error ? (
        <QueryNotice message="Could not load client reviews" retry={() => void reviews.refetch()} />
      ) : null}
      {error ? <QueryNotice message={error} /> : null}
      {(reviews.data ?? []).map((review, index) => {
        const visible = expanded === review.id || (index === 0 && canDecide);
        return (
          <View key={review.id} style={{ gap: spacing.small }}>
            <BodyText>
              {reviewHeadline(review)} · {formatDateTime(review.created_at)}
            </BodyText>
            {!review.current ? <BodyText>Previous version</BodyText> : null}
            {review.note ? (
              <BodyText selectable style={strong}>
                {review.note}
              </BodyText>
            ) : null}
            {review.feedback ? (
              <BodyText selectable style={strong}>
                {review.feedback}
              </BodyText>
            ) : null}
            {index === 0 && canDecide ? null : (
              <Button
                title={visible ? "Hide submitted version" : "Inspect submitted version"}
                intent="quiet"
                accessibilityState={{ expanded: visible }}
                onPress={() => setExpanded(visible ? null : review.id)}
              />
            )}
            {visible ? <ReviewSnapshot publication={review.snapshot} /> : null}
            {index === 0 && canDecide ? (
              <>
                <BodyText>Approval does not publish the post.</BodyText>
                <TextField
                  accessibilityLabel="Feedback"
                  placeholder="Feedback"
                  multiline
                  maxLength={4000}
                  editable={!busy}
                  value={feedback}
                  onChangeText={(text) => setNote({ version, text })}
                />
                <Button
                  title="Approve this version"
                  intent="primary"
                  disabled={busy || reviews.isFetching}
                  onPress={() => void run(() => decide("approved"))}
                />
                <Button
                  title="Request changes"
                  intent="ordinary"
                  disabled={busy || reviews.isFetching || !feedback.trim()}
                  onPress={() => void run(() => decide("changes_requested"))}
                />
              </>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}
const ReviewSnapshot = memo(function ReviewSnapshot({ publication }: { publication: Publication }) {
  const { colors, spacing } = useNativeTheme().manifest;
  const accounts = useAccounts();
  const byId = new Map(accounts.data?.map((account) => [account.id, account]));
  return (
    <View style={{ gap: spacing.medium }}>
      {(publication.renditions ?? []).map((rendition) => (
        <View key={rendition.id} style={{ gap: spacing.small }}>
          <SectionHeader
            label={`${byId.get(rendition.social_account_id)?.alias || byId.get(rendition.social_account_id)?.account_username || rendition.social_account_id} · ${platformLabel(rendition.platform)}`}
          />
          {rendition.target_key && rendition.target_key !== rendition.platform ? (
            <BodyText selectable>{rendition.target_key}</BodyText>
          ) : null}
          <BodyText>
            {rendition.schedule_override || publication.scheduled_at
              ? formatDateTime(rendition.schedule_override || publication.scheduled_at!)
              : "Publishing time will be chosen later."}
          </BodyText>
          {(rendition.segments?.length ? rendition.segments : [null]).map((segment, index) => {
            const title = segment?.title?.trim()
              ? segment.title
              : rendition.title || publication.title;
            const description = segment?.description?.trim()
              ? segment.description
              : rendition.description;
            const settings = { ...rendition.settings, ...segment?.settings };
            return (
              <View key={segment?.id ?? rendition.id} style={{ gap: spacing.small }}>
                {title ? <BodyText selectable>Title: {title}</BodyText> : null}
                {description ? <BodyText selectable>Description: {description}</BodyText> : null}
                <BodyText selectable style={{ color: colors.onSurface }}>
                  {segment?.body ?? rendition.body}
                </BodyText>
                {segment?.url ? <BodyText selectable>{segment.url}</BodyText> : null}
                {(segment?.output_media ?? segment?.media ?? rendition.media ?? []).map((media) => (
                  <View key={media.id} style={{ gap: spacing.small }}>
                    <ReviewAttachment media={media} />
                    {media.alt_text ? <BodyText selectable>{media.alt_text}</BodyText> : null}
                  </View>
                ))}
                {Object.entries(settings)
                  .filter(
                    ([key, value]) =>
                      value != null &&
                      value !== "" &&
                      (key !== "first_comment" ||
                        index === 0 ||
                        segment?.settings?.first_comment === value),
                  )
                  .map(([key, value]) => (
                    <BodyText selectable key={key}>
                      {key === "first_comment" ? "First comment" : key.replaceAll("_", " ")}:{" "}
                      {typeof value === "object" ? JSON.stringify(value, null, 2) : String(value)}
                    </BodyText>
                  ))}
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
});
