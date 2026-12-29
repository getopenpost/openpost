import { countUTF8Bytes } from "@openpost/platform-text";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { inboxQueryKeys } from "@openpost/query-catalog";
import { useComment } from "@/lib/inbox/queries";
import { commentAction, setCommentState } from "@/lib/inbox/api";
import { useInboxOnline } from "@/lib/inbox/connection";
import { useOwnerReplyRemoval, usePublicReply } from "@/lib/inbox/use-public-reply";
import { useInboxJob } from "@/lib/inbox/use-job";
import { captureApiRequestIdentity, apiRequestIdentityIsCurrent } from "@/lib/api/client";
import { useInboxUpdates } from "@/lib/inbox/lifecycle";
import { newInboxOperationId } from "@/lib/inbox/storage";
import { useAccounts, useWorkspaceCapabilities } from "@/lib/queries";

export function useCommentActions(workspaceId: string, id: string, focused: boolean) {
  const item = useComment(id);
  const comment = item.data?.item;
  const accounts = useAccounts();
  const account = accounts.data?.find((row) => row.id === comment?.social_account_id);
  const canEdit = !!useWorkspaceCapabilities()?.can_edit;
  const queryClient = useQueryClient();
  const online = useInboxOnline();
  const isReview = comment?.kind === "review";
  const activityName = isReview ? "review" : comment?.kind === "mention" ? "mention" : "comment";
  const authorName = comment?.subject?.review?.anonymous
    ? "Anonymous reviewer"
    : comment?.author_name || comment?.author_handle || "Unknown author";
  const reviewActive = isReview && comment?.reply_operation_state === "active";
  const replyable = canEdit && !!comment?.can_reply && !comment.deleted_at && !comment.archived_at;
  const reply = usePublicReply(workspaceId, id, replyable);
  const replyUncertain =
    reply.operation?.state === "ambiguous" || reply.operation?.state === "sending";
  const canSubmitReply = replyable && (!reviewActive || replyUncertain);
  const removal = useOwnerReplyRemoval(workspaceId, id, canEdit && isReview);
  const removalUncertain =
    removal.operation?.state === "ambiguous" || removal.operation?.state === "sending";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [undoArchive, setUndoArchive] = useState<boolean | null>(null);
  const [moderationJobId, setModerationJobId] = useState<string>();
  const moderation = useInboxJob(workspaceId, isReview ? comment?.reply_job_id : moderationJobId);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const liveError = useInboxUpdates("comments");
  const commentRead = comment?.read_at;
  const commentId = comment?.id;
  useEffect(() => {
    if (!canEdit || !focused || !commentId || commentRead) return;
    void setCommentState(workspaceId, id, { read: true }, canEdit)
      .then(() =>
        queryClient.invalidateQueries({
          queryKey: inboxQueryKeys.engagementRoot(workspaceId),
        }),
      )
      .catch(() => setError("Could not mark this comment read. Reopen it to retry."));
  }, [canEdit, commentId, commentRead, focused, workspaceId, id, queryClient]);
  useEffect(() => {
    if (moderation.job?.status === "completed")
      void queryClient.invalidateQueries({
        queryKey: inboxQueryKeys.engagementRoot(workspaceId),
      });
  }, [moderation.job, queryClient, workspaceId]);
  useEffect(() => {
    if (removal.receipt.job?.status === "completed")
      void queryClient.invalidateQueries({
        queryKey: inboxQueryKeys.engagementRoot(workspaceId),
      });
  }, [removal.receipt.job, queryClient, workspaceId]);
  async function archive(archived: boolean, undo = false) {
    if (!canEdit || !comment || inFlight.current) return;
    const identity = captureApiRequestIdentity();
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await setCommentState(workspaceId, id, { archived }, canEdit);
      if (!mounted.current || !apiRequestIdentityIsCurrent(identity)) return;
      setUndoArchive(undo ? null : !!comment.archived_at);
      setNotice(
        `${activityName[0].toUpperCase()}${activityName.slice(1)} ${archived ? "archived" : "reopened"}`,
      );
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: inboxQueryKeys.engagementRoot(workspaceId),
        }),
        queryClient.invalidateQueries({
          queryKey: inboxQueryKeys.summary(workspaceId),
        }),
      ]);
    } catch (cause) {
      if (mounted.current && apiRequestIdentityIsCurrent(identity))
        setError(cause instanceof Error ? cause.message : "Could not update comment.");
    } finally {
      inFlight.current = false;
      if (mounted.current && apiRequestIdentityIsCurrent(identity)) setBusy(false);
    }
  }
  async function action(kind: "hide" | "delete" | "like" | "unlike") {
    if (!canEdit || !comment || inFlight.current) return;
    const identity = captureApiRequestIdentity();
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const receipt = await commentAction(workspaceId, id, kind, undefined, newInboxOperationId());
      if (!mounted.current || !apiRequestIdentityIsCurrent(identity)) return;
      if (!receipt.job_id) throw new Error("The server did not confirm a durable action receipt.");
      setModerationJobId(receipt.job_id);
      setNotice("Action queued. Waiting for network confirmation.");
      return receipt.job_id;
    } catch (cause) {
      if (mounted.current && apiRequestIdentityIsCurrent(identity))
        setError(
          cause instanceof Error
            ? cause.message
            : "Could not confirm this action. Check the thread before trying again.",
        );
    } finally {
      inFlight.current = false;
      if (mounted.current && apiRequestIdentityIsCurrent(identity)) setBusy(false);
    }
  }

  const replyState = reply.operation?.state;
  const replyText = reply.text.trim();
  const byteCount = countUTF8Bytes(replyText);
  const byteLimit = isReview ? 4096 : null;
  const mayEditText =
    replyable && !reviewActive && (!reply.operation || replyState === "confirmed");
  const ownerReply = isReview && mayEditText ? comment?.subject?.review?.owner_reply : null;
  const replyForm = {
    ownerReply,
    byteCount,
    byteLimit,
    editable: mayEditText && reply.ready && !busy,
    disabled:
      !online ||
      !canSubmitReply ||
      !reply.ready ||
      !replyText ||
      (byteLimit !== null && byteCount > byteLimit) ||
      !!reply.operation?.jobId ||
      replyState === "failed",
    sending: replyState === "sending",
    label:
      replyState === "ambiguous" && !reply.operation?.jobId
        ? "Retry public reply safely"
        : isReview
          ? "Save owner reply"
          : "Reply publicly",
    editOwnerReply: () => {
      const text = ownerReply?.text || "";
      if (replyState === "confirmed") reply.startNewReply(text);
      else reply.setText(text);
    },
  };
  return {
    item,
    comment,
    account,
    canEdit,
    online,
    isReview,
    activityName,
    authorName,
    reviewActive,
    reply,
    replyable,
    replyForm,
    removal,
    removalUncertain,
    busy,
    error,
    notice,
    undoArchive,
    moderation,
    archive,
    action,
    liveError,
  };
}
