import { ConfirmDrawer } from "@/components/confirm-drawer";
import { selectionHaptic } from "@/lib/haptics";
import { useCommentActions } from "@/lib/inbox/use-comment-actions";
import { ReviewContext } from "@/components/inbox/review-context";
import { InboxSessionBoundary } from "@/components/inbox/session-boundary";
import { useRef, useState } from "react";
import { Linking, ScrollView, View, type TextInput } from "react-native";
import { Stack, useLocalSearchParams, router } from "expo-router";
import { useHeaderHeight, useIsFocused } from "expo-router/react-navigation";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AccountAvatar } from "@/components/account-avatar";
import { InboxComposer } from "@/components/inbox/composer";
import { BodyText, Button, ContentTitle, Screen } from "@/components/ui";
import { DelayedQueryPlaceholder, QueryNotice } from "@/components/query-state";
import { NativeText as Text } from "@/components/native-text";
import { MediaImage } from "@/components/media-image";
import { orderedCommentAncestors } from "@/lib/inbox/ancestors";
import { useWorkspaceId } from "@/lib/queries";
import { formatDateTime, platformLabel } from "@/lib/format";
import { useNativeTheme } from "@/theme";

export default function CommentScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const workspaceId = useWorkspaceId() ?? "";
  return (
    <InboxSessionBoundary>
      <CommentContent key={`${workspaceId}:${id}`} workspaceId={workspaceId} id={id} />
    </InboxSessionBoundary>
  );
}
function CommentContent({ workspaceId, id }: { workspaceId: string; id: string }) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const headerHeight = useHeaderHeight();
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const actions = useCommentActions(workspaceId, id, focused);
  const { item, comment, isReview, reply, liveError, error, moderation, notice } = actions;
  return (
    <Screen safeTop={false}>
      <Stack.Screen
        options={{
          title: isReview ? "Business review" : comment?.kind === "mention" ? "Mention" : "Comment",
          headerRight:
            comment && actions.canEdit
              ? () => (
                  <Button
                    title={comment.archived_at ? "Reopen" : "Archive"}
                    intent="quiet"
                    disabled={actions.busy || moderation.checking}
                    onPress={() => void actions.archive(!comment.archived_at)}
                    style={{ paddingHorizontal: spacing.small }}
                  />
                )
              : undefined,
          headerLeft: router.canGoBack()
            ? undefined
            : () => (
                <Button
                  title="Inbox"
                  intent="quiet"
                  onPress={() => router.replace("/(tabs)/inbox")}
                />
              ),
          headerShown: true,
        }}
      />
      <KeyboardAvoidingView
        behavior="padding"
        // The composer already clears the home indicator, which the keyboard covers.
        keyboardVerticalOffset={headerHeight - insets.bottom + spacing.small}
        style={{ flex: 1 }}
      >
        <ScrollView
          style={{ flex: 1 }}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: spacing.large, gap: 20 }}
        >
          <DelayedQueryPlaceholder pending={item.isPending} shape="detail" />
          {item.isError ? (
            <QueryNotice
              message={item.error instanceof Error ? item.error.message : "Could not load comment"}
              retry={() => void item.refetch()}
            />
          ) : null}
          {comment ? (
            <>
              <PublicationContext comment={comment} isReview={isReview} />
              <ReviewReceipts actions={actions} comment={comment} />
              <CommentThread actions={actions} comment={comment} />
              {actions.canEdit ? <ModerationControls actions={actions} comment={comment} /> : null}
            </>
          ) : null}
          {liveError ? <BodyText>Reconnecting…</BodyText> : null}
          {error ? <QueryNotice message={error} /> : null}
          {moderation.job?.status === "completed" ? (
            <BodyText accessibilityLiveRegion="polite">Done on the network.</BodyText>
          ) : moderation.job?.status === "failed" ? (
            <View accessible accessibilityRole="alert" style={{ gap: spacing.extraSmall }}>
              <BodyText style={{ color: colors.onSurface }}>
                Could not confirm the {actions.moderationName}. Check the original thread.
              </BodyText>
              {moderation.job.last_error ? (
                <BodyText style={typography.labelMedium}>{moderation.job.last_error}</BodyText>
              ) : null}
            </View>
          ) : moderation.needsCheck ? (
            <QueryNotice
              message="The network has not confirmed this yet. Check the original thread before trying again."
              retry={moderation.check}
            />
          ) : notice ? (
            <BodyText accessibilityLiveRegion="polite">{notice}</BodyText>
          ) : null}
          <ReplyHistory history={reply.history} />
        </ScrollView>
        {comment ? <PublicReplyComposer actions={actions} comment={comment} /> : null}
      </KeyboardAvoidingView>
    </Screen>
  );
}

type CommentActions = ReturnType<typeof useCommentActions>;
type Comment = NonNullable<CommentActions["comment"]>;

function PublicationContext({ comment, isReview }: { comment: Comment; isReview: boolean }) {
  const { colors, spacing } = useNativeTheme().manifest;
  const [expanded, setExpanded] = useState(false);
  const title = comment.publication_title?.trim() ?? "";
  const excerpt = comment.publication_excerpt?.trim() ?? "";
  // A post without its own title is titled with its first words, so show those once.
  const repeated = excerpt.startsWith(title.replace(/(…|\.{3})$/, "").trim());
  const text = repeated ? excerpt : [title, excerpt].filter(Boolean).join("\n");
  const url = /^https?:\/\//.test(comment.provider_post_url ?? "")
    ? comment.provider_post_url
    : undefined;
  return (
    <>
      {isReview || comment.kind === "mention" ? null : (
        <View
          style={{
            borderStartColor: colors.outlineVariant,
            borderStartWidth: 2,
            gap: spacing.extraSmall,
            paddingStart: spacing.medium,
          }}
        >
          <BodyText>{text ? "On your post" : "The original post is unavailable."}</BodyText>
          {text ? (
            <BodyText
              numberOfLines={expanded ? undefined : 3}
              onPress={() => setExpanded((value) => !value)}
              accessibilityState={{ expanded }}
              style={{ color: colors.onSurface }}
            >
              {text}
            </BodyText>
          ) : null}
        </View>
      )}
      {url ? (
        <Button
          title={`Open on ${platformLabel(comment.platform)}`}
          accessibilityRole="link"
          intent="link"
          onPress={() => void Linking.openURL(url)}
          style={{ alignSelf: "flex-start", paddingHorizontal: 0 }}
        />
      ) : null}
      {comment.subject?.review ? <ReviewContext review={comment.subject.review} /> : null}
    </>
  );
}

function ReviewReceipts({
  comment,
  actions,
}: {
  comment: Comment;
  actions: Pick<
    CommentActions,
    | "removal"
    | "removalUncertain"
    | "canEdit"
    | "online"
    | "isReview"
    | "moderation"
    | "reviewActive"
  >;
}) {
  const { removal, removalUncertain, canEdit, online, isReview, moderation, reviewActive } =
    actions;
  return (
    <>
      {removal.operation ? (
        <View style={{ gap: 8 }}>
          <BodyText selectable>Removal intent: {removal.operation.operationId}</BodyText>
          {removal.operation.jobId ? (
            <BodyText selectable>Removal receipt: {removal.operation.jobId}</BodyText>
          ) : null}
          <BodyText>
            Removal status: {removal.receipt.job?.status ?? removal.operation.state}
          </BodyText>
          {removal.error ? <QueryNotice message={removal.error} /> : null}
          {removalUncertain ? (
            <Button
              title="Recover removal receipt"
              intent="ordinary"
              onPress={removal.submit}
              disabled={!canEdit || !online || removal.operation.state === "sending"}
            />
          ) : null}
          {removal.operation.jobId ? (
            <Button
              title="Check removal receipt"
              intent="ordinary"
              onPress={removal.receipt.check}
              disabled={removal.receipt.checking}
            />
          ) : null}
        </View>
      ) : null}
      {isReview && comment.reply_job_id ? (
        <View style={{ gap: 8 }}>
          <BodyText selectable>Reply receipt: {comment.reply_job_id}</BodyText>
          <BodyText>
            Reply operation:{" "}
            {moderation.job?.status || comment.reply_operation_state || "Not specified"}
          </BodyText>
          {reviewActive ? (
            <BodyText>
              A reply operation is still being checked. Inspect its receipt before replacing it.
            </BodyText>
          ) : null}
          <Button
            title="Check reply receipt"
            intent="ordinary"
            onPress={moderation.check}
            disabled={moderation.checking}
          />
        </View>
      ) : null}
    </>
  );
}

function CommentThread({
  comment,
  actions,
}: {
  comment: Comment;
  actions: Pick<CommentActions, "item" | "authorName" | "isReview">;
}) {
  const { item, authorName, isReview } = actions;
  const { colors, shape } = useNativeTheme().manifest;
  const ancestors = orderedCommentAncestors(comment, item.data?.parents ?? []);
  return (
    <>
      {comment.parent_remote_id ? (
        <View style={{ gap: 6 }}>
          <ContentTitle>Earlier in this thread</ContentTitle>
          {ancestors.length ? (
            <View style={{ gap: 12 }}>
              {ancestors[0].parent_remote_id ? (
                <BodyText>Earlier replies are not available.</BodyText>
              ) : null}
              {ancestors.map((ancestor) => (
                <View key={ancestor.id} style={{ gap: 4 }}>
                  <BodyText>
                    {ancestor.author_name || ancestor.author_handle || "Unknown author"}
                  </BodyText>
                  <BodyText selectable>
                    {ancestor.deleted_at ? "This comment was deleted." : ancestor.body}
                  </BodyText>
                </View>
              ))}
            </View>
          ) : (
            <BodyText>
              {item.isPending || item.isPlaceholderData
                ? "Loading…"
                : "The comment before this one is not available."}
            </BodyText>
          )}
        </View>
      ) : null}
      <View style={{ gap: 12 }}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 12,
          }}
        >
          <AccountAvatar
            name={authorName}
            platform={comment.platform}
            avatarUrl={comment.author_avatar_url}
            size={40}
          />
          <View style={{ flex: 1 }}>
            <ContentTitle>{authorName}</ContentTitle>
            <BodyText>
              {[
                comment.author_handle,
                platformLabel(comment.platform),
                formatDateTime(comment.remote_created_at || comment.created_at),
              ]
                .filter(Boolean)
                .join(" · ")}
            </BodyText>
          </View>
        </View>
        <BodyText selectable style={{ color: colors.onSurface }}>
          {comment.deleted_at
            ? "This item was deleted."
            : comment.body || (isReview ? "Rating without written feedback" : "")}
        </BodyText>
        {comment.hidden ? <BodyText>Hidden on the network</BodyText> : null}
        {comment.attachments?.map((attachment, index) =>
          attachment.type === "image" ? (
            <MediaImage
              key={index}
              uri={attachment.url}
              accessibilityLabel={attachment.name || "Comment attachment"}
              contentFit="contain"
              style={{
                height: 180,
                width: "100%",
                borderRadius: shape.medium,
              }}
            />
          ) : null,
        )}
      </View>
    </>
  );
}

function ModerationControls({
  comment,
  actions,
}: {
  comment: Comment;
  actions: Pick<
    CommentActions,
    | "error"
    | "busy"
    | "moderation"
    | "action"
    | "removal"
    | "removalUncertain"
    | "reviewActive"
    | "online"
  >;
}) {
  const { busy, moderation, action, removal, removalUncertain, reviewActive, online } = actions;
  const { spacing } = useNativeTheme().manifest;
  const [confirm, setConfirm] = useState<"reply" | "comment" | null>(null);
  const compactAction = { minHeight: 44, paddingHorizontal: spacing.medium };
  const removalDisabled =
    busy ||
    !online ||
    !removal.ready ||
    (reviewActive && !removalUncertain) ||
    removal.operation?.state === "queued" ||
    removal.operation?.state === "sending";

  async function confirmAction() {
    if (confirm === "reply") {
      if (!comment.can_delete_reply || removalDisabled) throw new Error("Removal unavailable");
      if (removal.operation?.state === "confirmed" || removal.operation?.state === "failed") {
        await removal.startNewReply("");
      }
      if (!(await removal.submit())) throw new Error("Removal unconfirmed");
    } else if (!comment.can_delete || busy || moderation.checking || !(await action("delete"))) {
      throw new Error("Deletion unconfirmed");
    }
  }
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {!comment.deleted_at ? (
        <>
          {comment.can_like && !comment.liked ? (
            <Button
              title="Like"
              intent="ordinary"
              disabled={busy || moderation.checking}
              onPress={() => void action("like")}
              style={compactAction}
            />
          ) : null}
          {comment.can_unlike && comment.liked ? (
            <Button
              title="Unlike"
              intent="ordinary"
              disabled={busy || moderation.checking}
              onPress={() => void action("unlike")}
              style={compactAction}
            />
          ) : null}
          {comment.can_hide && !comment.hidden ? (
            <Button
              title="Hide"
              intent="ordinary"
              disabled={busy || moderation.checking}
              onPress={() => void action("hide")}
              style={compactAction}
            />
          ) : null}
          {comment.can_delete_reply ? (
            <Button
              title={removalUncertain ? "Retry reply removal safely" : "Remove your reply"}
              intent="destructive"
              disabled={removalDisabled}
              onPress={() => setConfirm("reply")}
              style={compactAction}
            />
          ) : null}
          {comment.can_delete ? (
            <Button
              title="Delete"
              intent="destructive"
              disabled={busy || moderation.checking}
              onPress={() => setConfirm("comment")}
              style={compactAction}
            />
          ) : null}
        </>
      ) : null}
      <ConfirmDrawer
        open={confirm !== null}
        title={confirm === "reply" ? "Remove your reply?" : "Delete comment?"}
        body={
          confirm === "reply"
            ? "Remove only your reply from Google. The customer review stays visible."
            : "This removes the comment from the network. This cannot be undone."
        }
        confirmLabel={confirm === "reply" ? "Remove reply" : "Delete"}
        errorMessage={
          (confirm === "reply" ? removal.error : actions.error) ??
          "Could not confirm this action. Check the thread before trying again."
        }
        onConfirm={confirmAction}
        onDismiss={() => setConfirm(null)}
      />
    </View>
  );
}

function ReplyHistory({ history }: { history: CommentActions["reply"]["history"] }) {
  const [showReceipts, setShowReceipts] = useState(false);
  if (!history.length) return null;
  return (
    <View style={{ gap: 8 }}>
      <Button
        title={`Earlier replies (${history.length})`}
        intent="quiet"
        accessibilityState={{ expanded: showReceipts }}
        onPress={() => setShowReceipts((value) => !value)}
        style={{
          alignSelf: "flex-start",
          minHeight: 44,
          paddingHorizontal: 0,
        }}
      />
      {showReceipts
        ? history.map((receipt) => (
            <View key={receipt.operationId} style={{ gap: 6, paddingVertical: 8 }}>
              <ContentTitle>
                {receipt.state === "confirmed" ? "Accepted reply" : "Failed reply"} ·{" "}
                {formatDateTime(receipt.createdAt)}
              </ContentTitle>
              <BodyText selectable>{receipt.body}</BodyText>
              {receipt.error ? <BodyText>{receipt.error}</BodyText> : null}
              <BodyText selectable>Receipt: {receipt.jobId}</BodyText>
            </View>
          ))
        : null}
    </View>
  );
}

function PublicReplyComposer({
  comment,
  actions,
}: {
  comment: Comment;
  actions: Pick<
    CommentActions,
    | "account"
    | "online"
    | "replyable"
    | "reviewActive"
    | "canEdit"
    | "reply"
    | "isReview"
    | "replyForm"
  >;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const { account, online, replyable, reviewActive, canEdit, reply, isReview, replyForm } = actions;
  const input = useRef<TextInput>(null);
  const failed = reply.operation?.state === "failed";
  const from =
    account?.alias || comment.account_username || account?.account_username || "connected account";
  const closed = reviewActive
    ? "An earlier reply is still being checked."
    : comment.deleted_at
      ? "This comment has been deleted."
      : comment.archived_at
        ? "Reopen this to reply."
        : !canEdit
          ? "Your role in this workspace cannot reply."
          : !replyable
            ? "This network or account does not support replies here."
            : null;
  return (
    <InboxComposer
      inputRef={input}
      accessibilityLabel="Public reply"
      placeholder="Write a public reply"
      editable={replyForm.editable}
      value={reply.text}
      onChangeText={reply.setText}
      action={
        !replyable && !reply.text
          ? null
          : failed
            ? {
                label: "Edit",
                accessibilityLabel: "Edit this reply and send it again",
                disabled: !replyable,
                intent: "ordinary",
                onPress: () =>
                  void reply
                    .startNewReply()
                    .then(() => requestAnimationFrame(() => input.current?.focus())),
              }
            : {
                label: replyForm.shortLabel,
                accessibilityLabel: replyForm.label,
                disabled: replyForm.disabled,
                loading: replyForm.sending,
                onPress: () =>
                  void reply.submit().then((sent) => {
                    if (sent) void selectionHaptic();
                  }),
              }
      }
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        style={{ flexGrow: 0, maxHeight: 220 }}
        contentContainerStyle={{ gap: spacing.small }}
      >
        <PublicReplyFeedback
          reply={reply}
          isReview={isReview}
          threadUrl={comment.provider_post_url}
        />
        {!online ? <BodyText>You’re offline. Your draft is saved.</BodyText> : null}
        {closed ? (
          <BodyText>{closed}</BodyText>
        ) : (
          <BodyText style={typography.labelMedium}>
            Public reply as <Text style={{ color: colors.onSurface }}>{from}</Text>
          </BodyText>
        )}
        {replyForm.ownerReply ? (
          <Button
            title="Edit your reply"
            intent="ordinary"
            onPress={replyForm.editOwnerReply}
            style={{ alignSelf: "flex-start" }}
          />
        ) : null}
        {replyForm.byteLimit && replyForm.byteCount > replyForm.byteLimit * 0.8 ? (
          <BodyText>
            {replyForm.byteCount}/{replyForm.byteLimit} bytes
          </BodyText>
        ) : null}
      </ScrollView>
    </InboxComposer>
  );
}

function PublicReplyFeedback({
  reply,
  isReview,
  threadUrl,
}: {
  reply: CommentActions["reply"];
  isReview: boolean;
  threadUrl?: string | null;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const { operation, receipt } = reply;
  const unsure = receipt.needsCheck || !!receipt.error;
  const showThread =
    operation?.state !== "confirmed" && !!operation?.jobId && /^https?:\/\//.test(threadUrl ?? "");
  return (
    <>
      {operation?.state === "confirmed" ? (
        <BodyText accessibilityLiveRegion="polite">
          {isReview ? "Google accepted your reply and may review it first." : "Reply published."}
        </BodyText>
      ) : operation?.state === "failed" ? (
        <View accessible accessibilityRole="alert" style={{ gap: spacing.extraSmall }}>
          <BodyText style={{ color: colors.onSurface }}>
            Could not confirm this reply. Check the thread before you send it again.
          </BodyText>
          {operation.error ? (
            <BodyText style={typography.labelMedium}>{operation.error}</BodyText>
          ) : null}
        </View>
      ) : unsure ? (
        <BodyText accessibilityRole="alert">
          The network has not confirmed this reply. {receipt.error ?? "Your text is saved."}
        </BodyText>
      ) : operation?.jobId ? (
        <BodyText accessibilityLiveRegion="polite">Sending to the network…</BodyText>
      ) : operation?.state === "ambiguous" && !reply.error ? (
        <BodyText>Could not confirm this reply. Retry sends it only once.</BodyText>
      ) : null}
      {reply.error ? <BodyText accessibilityRole="alert">{reply.error}</BodyText> : null}
      {showThread || (unsure && operation?.jobId) ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.small }}>
          {unsure && operation?.state !== "failed" ? (
            <Button
              title="Check again"
              intent="ordinary"
              disabled={receipt.checking}
              onPress={receipt.check}
            />
          ) : null}
          {showThread ? (
            <Button
              title="Open thread"
              accessibilityRole="link"
              intent="link"
              onPress={() => void Linking.openURL(threadUrl!)}
              style={{ paddingHorizontal: 0 }}
            />
          ) : null}
        </View>
      ) : null}
    </>
  );
}
