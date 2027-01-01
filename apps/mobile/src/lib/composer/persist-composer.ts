import { errorMessage, type Api } from "@/lib/api/client";
import { publicationContentUpdate } from "@/lib/publication-content";
import { mobileRenditionInput } from "@/lib/publication-renditions";
import { resolveDestinationCapabilities } from "@/lib/destination-readiness";
import type { publicationDestinations } from "@/lib/destination-selection";
import type { Publication } from "@/lib/query-cache";
import { trackedLinksForSave } from "@/lib/tracked-links";
import { requireCurrentQueryActor } from "@/lib/query-session";
import { carryEdits } from "./carry-edits";
import { workspaceScopeIsCurrent, type EditorMutationScope } from "./scope";
import type { ComposerDraft } from "./use-composer-draft";
import type { ComposerAttachments } from "./attachments";
import type { ComposerReadiness } from "./use-composer-readiness";

/** The post moved on without this editor, so saving again can only fail the same way. */
export class PostChangedError extends Error {}

/** One new post, however often its creation has to be asked for. */
export type DraftCreation = { key: string; text: string };

export async function httpError(
  response: Response | undefined,
  fallback: string,
  problem: unknown,
): Promise<Error> {
  if (response?.status === 409) {
    return new PostChangedError(
      "This post changed elsewhere. Close and open it again to see both versions.",
    );
  }
  return new Error(errorMessage(response, fallback, problem));
}

function receivedPublication(data: Publication | undefined, fallback: string): Publication {
  if (!data || !Number.isSafeInteger(data.revision)) throw new Error(fallback);
  return data;
}

export function composerPersistence({
  draft,
  destinations,
  resolveAttachments,
  readiness,
  creation,
}: {
  draft: ComposerDraft;
  destinations: ReturnType<typeof publicationDestinations>;
  resolveAttachments: ComposerAttachments["resolveAttachments"];
  readiness: Pick<ComposerReadiness, "computeReadinessInput" | "selectedImageIDs">;
  creation: { current: DraftCreation | null };
}) {
  const { body, attachments, scheduledAt, acceptSnapshot, snapshot, markEditorDirty } = draft;

  /** The same request again returns the same draft, so a lost answer never leaves two. */
  async function create(scope: EditorMutationScope, requestApi: Api): Promise<Publication> {
    creation.current ??= {
      key: `mobile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
      text: body,
    };
    const { data, error, response } = await requestApi.POST("/publications", {
      params: { header: { "Idempotency-Key": creation.current.key } },
      body: {
        workspace_id: scope.workspaceId,
        creation_preset: "post",
        content_profile: "short_text",
        title: "",
        source_text: creation.current.text,
      },
    });
    if (error) throw new Error(errorMessage(response, "Could not save", error));
    requireCurrentQueryActor(scope);
    const created = receivedPublication(data, "The server did not return the saved draft.");
    if (workspaceScopeIsCurrent(scope)) acceptSnapshot(created, snapshot);
    return created;
  }

  async function persist(
    scope: EditorMutationScope,
    requestApi: Api,
    scheduleOverride?: Date,
  ): Promise<{ publication: Publication; mediaIds: string[] }> {
    requireCurrentQueryActor(scope);
    markEditorDirty();
    // A pending catalogue can look like an empty replacement set. Never start a partial save.
    if (!destinations.resolved) throw new Error("Wait for destinations to load before saving.");
    const { selectable: destinationIds, activeSetId: activeSocialSetId } = destinations;
    let saved = snapshot;
    const accept = (next: Publication) => {
      if (workspaceScopeIsCurrent(scope)) acceptSnapshot(next, saved);
      return next;
    };
    const media = await resolveAttachments(scope, requestApi);
    requireCurrentQueryActor(scope);
    if (!saved.id) saved = await create(scope, requestApi);
    const publicationId = saved.id;
    const edits = carryEdits(snapshot, saved, draft);
    const { canonicalTextEdits, renditionTextEdits, annotatedRenditionEdits } = edits;
    // Explicit empty descriptions override the previous saved text.
    const baselineAlt = new Map(
      (saved.segments?.[0]?.media ?? saved.media ?? []).map((item) => [
        item.id,
        item.alt_text ?? "",
      ]),
    );
    const altByLocalId = new Map(attachments.map((item) => [item.localId, item.altText]));
    const altOverrides = new Map<string, string>();
    for (const item of media) {
      const altText = altByLocalId.get(item.localId) ?? "";
      const previous = baselineAlt.get(item.mediaId);
      if (previous === undefined ? altText !== "" : altText !== previous) {
        altOverrides.set(item.mediaId, altText);
      }
    }
    const renditionMedia = media.map((item) => ({
      mediaId: item.mediaId,
      mimeType: item.mimeType,
      altText: altOverrides.get(item.mediaId),
    }));
    // Removal follows the full selection, including unavailable rows skipped by the upsert.
    const activeAccounts = new Set(destinations.selectedIds);
    const removed = (saved.renditions ?? []).filter(
      (rendition) =>
        rendition.social_account_id && !activeAccounts.has(rendition.social_account_id),
    );
    const recordedAccounts = new Map(
      (saved.renditions ?? []).map((item) => [item.social_account_id, item.output_profile]),
    );
    const addedAccounts = destinationIds.filter((accountId) => !recordedAccounts.has(accountId));
    const mediaIds = media.map((item) => item.mediaId);
    const addedCapabilities = addedAccounts.length
      ? await resolveDestinationCapabilities(
          requestApi,
          readiness.computeReadinessInput(mediaIds, addedAccounts, saved),
        )
      : {};
    requireCurrentQueryActor(scope);

    const effectiveDate = scheduleOverride ?? scheduledAt;
    const previousTime = saved.scheduled_at ? new Date(saved.scheduled_at).getTime() : 0;
    const scheduleChanged = (effectiveDate?.getTime() ?? 0) !== previousTime;
    // A legacy draft has no authored segment title. Do not copy its internal name into a Story.
    const creatingStorySegment =
      !saved.segments?.length &&
      destinationIds.some(
        (id) =>
          (recordedAccounts.get(id) ?? addedCapabilities[id]?.output_profile) === "snapchat.story",
      );
    const update = await requestApi.PUT("/publications/{id}", {
      params: { path: { id: publicationId } },
      body: {
        expected_revision: saved.revision,
        ...publicationContentUpdate(
          creatingStorySegment ? { ...saved, title: "" } : saved,
          body,
          mediaIds,
          altOverrides,
          canonicalTextEdits,
          trackedLinksForSave({ ...edits, snapshot: saved }, destinations.selectedIds),
        ),
        ...(activeSocialSetId ? { social_set_id: activeSocialSetId } : {}),
        ...(scheduleChanged
          ? effectiveDate
            ? { scheduled_at: effectiveDate.toISOString() }
            : { clear_schedule: true }
          : {}),
      },
    });
    if (update.error) throw await httpError(update.response, "Could not save", update.error);
    requireCurrentQueryActor(scope);
    saved = accept(receivedPublication(update.data, "The server did not return the saved draft."));

    if (destinationIds.length) {
      const upsert = await requestApi.PUT("/publications/{id}/renditions", {
        params: { path: { id: publicationId } },
        body: {
          expected_revision: saved.revision,
          renditions: destinationIds.map((accountId) =>
            mobileRenditionInput(
              saved,
              accountId,
              renditionTextEdits[accountId],
              renditionMedia,
              annotatedRenditionEdits[accountId],
              addedCapabilities[accountId]?.segment_strategy,
              readiness.selectedImageIDs(
                accountId,
                addedCapabilities[accountId]?.output_profile,
                saved,
              ),
            ),
          ),
        },
      });
      if (upsert.error)
        throw await httpError(upsert.response, "Could not update destinations", upsert.error);
      requireCurrentQueryActor(scope);
      saved = accept(
        receivedPublication(upsert.data, "The server did not return the saved destinations."),
      );
    }

    for (const { social_account_id: accountId } of removed) {
      if (!accountId) continue;
      const removal = await requestApi.DELETE("/publications/{id}/renditions/{account_id}", {
        params: {
          path: { id: publicationId, account_id: accountId },
          query: { confirm: true, expected_revision: saved.revision },
        },
      });
      if (removal.error)
        throw await httpError(removal.response, "Could not remove destination", removal.error);
      requireCurrentQueryActor(scope);
      const revision = removal.data?.revision;
      if (revision === undefined || !Number.isSafeInteger(revision)) {
        throw new Error("The server did not return the saved destination revision.");
      }
      saved = accept({
        ...saved,
        revision,
        renditions: (saved.renditions ?? []).filter((item) => item.social_account_id !== accountId),
      });
    }

    return { publication: saved, mediaIds };
  }

  return persist;
}

export type PersistComposer = ReturnType<typeof composerPersistence>;
