import { recordNativeFirstComposition } from "@/lib/telemetry/composition";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { normalizePickedAttachments, pickMedia } from "@/lib/media-picker";
import { router } from "expo-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  publicationBuildQueryOptions,
  publicationBuildKeys,
  voiceProfilesQueryOptions,
} from "@openpost/query-catalog";
import {
  createIdeateAPI,
  buildIsRunning,
  type BuildRequest,
  type PostOption,
} from "@/lib/ideate/api";
import { ideateStorageKey, readIdeateBuild, rememberIdeateBuild } from "@/lib/ideate/storage";
import { useAccounts, useSocialSets, prefetchPublicationEditor } from "@/lib/queries";
import { captureApiRequestIdentity, apiRequestIdentityIsCurrent } from "@/lib/api/client";
import {
  applySocialSetSelection,
  isPublicationDestination,
  reconcileDestinationSelection,
} from "@/lib/destination-selection";
import { invalidatePublicationData } from "@/lib/query-cache";
import { MAX_MOBILE_ATTACHMENT_COUNT, uploadAttachment, type PendingAttachment } from "@/lib/media";
import { takePendingAttachments } from "@/lib/share";

type IdeateEntry = { idea?: string; build?: string; attachments?: string };

export function useIdeateBuild(workspaceId: string, params: IdeateEntry) {
  const queryClient = useQueryClient();
  const accounts = useAccounts();
  const sets = useSocialSets();
  const service = useMemo(() => createIdeateAPI(), []);
  const voices = useQuery(voiceProfilesQueryOptions(service, workspaceId));
  const storageKey = useMemo(() => ideateStorageKey(workspaceId), [workspaceId]);
  const [buildId, setBuildId] = useState(params.build ?? "");
  const [restoring, setRestoring] = useState(
    !(params.build || params.idea || params.attachments === "1"),
  );
  const [idea, setIdea] = useState(params.idea ?? "");
  const [notes, setNotes] = useState("");
  const [voiceId, setVoiceId] = useState("");
  const [socialSetId, setSocialSetId] = useState("");
  const [selected, setSelected] = useState<string[] | null>(null);
  const [assets, setAssets] = useState<{ id: string; name: string; mayPublish: boolean }[]>([]);
  const [busy, setBusy] = useState(false);
  const [selectingId, setSelectingId] = useState("");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [editingBuildId, setEditingBuildId] = useState<string | null>(null);
  const hydrated = useRef("");
  const controller = useRef<AbortController | null>(null);
  const mutation = useRef(false);
  const creation = useRef({ fingerprint: "", key: "" });
  const [initialAttachments] = useState(() =>
    params.attachments === "1" ? takePendingAttachments() : [],
  );
  const mounted = useRef(true);
  const buildQuery = useQuery({
    ...publicationBuildQueryOptions(service, workspaceId, buildId),
    refetchInterval: (query) => (buildIsRunning(query.state.data) ? 1200 : false),
  });
  const build = buildQuery.data;
  const editingIdea =
    !(build?.state === "ready" || build?.state === "committed") || editingBuildId === build.id;
  const { refetch: refetchBuild } = buildQuery;
  const running = buildIsRunning(build);
  const defaultSet = sets.data?.find((set) => set.is_default) ?? sets.data?.[0];
  const effectiveSet = socialSetId ? sets.data?.find((set) => set.id === socialSetId) : defaultSet;
  // The full selection in the order the user chose, including set members
  // whose account is gone. The drawer renders those as explicit, removable
  // rows; only publishable ids reach the build request.
  const fullSelection: string[] =
    selected ??
    (effectiveSet
      ? applySocialSetSelection(effectiveSet.accounts ?? [])
      : (accounts.data?.filter(isPublicationDestination).map((account) => account.id) ?? []));
  const accountIds =
    accounts.data === undefined
      ? fullSelection
      : reconcileDestinationSelection(fullSelection, accounts.data).selectable;
  const summarySetName =
    selected === null
      ? effectiveSet?.name
      : (sets.data?.find((set) => set.id === socialSetId)?.name ?? null);
  const disabled = busy || uploading || running || restoring;
  const options = build?.state === "ready" ? (build.result?.options ?? []) : [];

  useEffect(() => {
    let active = true;
    if (params.idea || params.build || params.attachments === "1") return;
    void readIdeateBuild(storageKey)
      .then((id) => {
        if (active && id) setBuildId(id);
      })
      .catch(() => {
        if (active) setError("Could not restore your last build.");
      })
      .finally(() => {
        if (active) setRestoring(false);
      });
    return () => {
      active = false;
    };
  }, [params.idea, params.build, params.attachments, storageKey]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort();
    };
  }, []);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active" && buildId) void refetchBuild();
    });
    return () => subscription.remove();
  }, [buildId, refetchBuild]);
  useEffect(() => {
    if (!build || hydrated.current === build.id) return;
    hydrated.current = build.id;
    setIdea(build.input.idea);
    setNotes(build.input.sources?.find((source) => source.id === "context:notes")?.text ?? "");
    setSelected((build.input.destinations ?? []).map((destination) => destination.account_id));
    setSocialSetId(build.social_set_id ?? "");
    setVoiceId(build.voice_profile_id ?? "");
    setAssets(
      (build.assets ?? []).map((asset) => ({
        id: asset.media_id,
        name: "Attached context",
        mayPublish: asset.may_publish,
      })),
    );
  }, [build]);

  async function action(run: (signal: AbortSignal, current: () => boolean) => Promise<void>) {
    if (mutation.current) return;
    mutation.current = true;
    const identity = captureApiRequestIdentity();
    const abort = new AbortController();
    controller.current?.abort();
    controller.current = abort;
    const current = () => !abort.signal.aborted && apiRequestIdentityIsCurrent(identity);
    setBusy(true);
    setError("");
    try {
      await run(abort.signal, current);
    } catch (cause) {
      if (current())
        setError(
          cause instanceof Error ? cause.message : "This action could not finish. Try again.",
        );
    } finally {
      mutation.current = false;
      if (current()) {
        setBusy(false);
        setSelectingId("");
      }
    }
  }
  function updateBuild(kind: "cancel" | "retry") {
    void action(async (signal, current) => {
      const next = await service[kind](buildId, signal);
      if (current()) await accept(next);
    });
  }

  async function attach(files?: PendingAttachment[]) {
    if (disabled && !files) return;
    const identity = captureApiRequestIdentity();
    const current = () => mounted.current && apiRequestIdentityIsCurrent(identity);
    setUploading(true);
    setError("");
    try {
      if (!files) {
        files = normalizePickedAttachments(
          await pickMedia({
            source: "library",
            mediaTypes: ["images", "videos"],
            multiple: true,
            limit: Math.max(1, MAX_MOBILE_ATTACHMENT_COUNT - assets.length),
          }),
        );
      }
      for (const file of files.slice(0, MAX_MOBILE_ATTACHMENT_COUNT - assets.length)) {
        if (!current()) return;
        const id = await uploadAttachment(file, { workspaceId });
        if (!current()) return;
        setAssets((previous) => [...previous, { id, name: file.filename, mayPublish: false }]);
      }
    } catch (cause) {
      if (current())
        setError(cause instanceof Error ? cause.message : "Could not attach this file.");
    } finally {
      if (current()) setUploading(false);
    }
  }
  const importAttachments = useEffectEvent(attach);
  useEffect(() => {
    if (initialAttachments.length) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      void importAttachments(initialAttachments);
    }
  }, [initialAttachments]);
  async function accept(next: Awaited<ReturnType<typeof service.create>>) {
    queryClient.setQueryData(publicationBuildKeys.detail(workspaceId, next.id), next);
    hydrated.current = next.id;
    setEditingBuildId(null);
    setBuildId(next.id);
    await rememberIdeateBuild(storageKey, next.id);
  }
  function generate() {
    if (disabled || !idea.trim() || !accountIds.length || accounts.isError || sets.isError) return;
    void action(async (signal, current) => {
      const request: BuildRequest = {
        workspace_id: workspaceId,
        idea: idea.trim(),
        option_count: 4,
        account_ids: accountIds,
        social_set_id: (selected === null ? effectiveSet?.id : socialSetId) || undefined,
        voice_profile_id: voiceId || undefined,
        context_notes: notes.trim() || undefined,
        destination_policy: "require_all",
        assets: assets.map((asset) => ({
          media_id: asset.id,
          role: "context",
          may_publish: asset.mayPublish,
        })),
      };
      const fingerprint = JSON.stringify(request);
      if (
        fingerprint !== creation.current.fingerprint ||
        build?.state === "ready" ||
        build?.state === "committed" ||
        build?.state === "cancelled"
      )
        creation.current = {
          fingerprint,
          key: `mobile-ideate-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        };
      const next = await service.create(request, creation.current.key, signal);
      if (current()) await accept(next);
    });
  }
  function openDraft(id: string) {
    router.push({ pathname: "/publications/[id]", params: { id } });
  }
  function choose(
    option: PostOption,
    render: (current: () => boolean) => Promise<{ account_id: string; media_id: string }[]>,
  ) {
    if (!build || disabled || mutation.current) return;
    setSelectingId(option.id);
    void action(async (signal, current) => {
      const media = await render(current);
      if (!current()) return;
      const result = await service.commit(build.id, build.revision, option, media, signal);
      if (!current()) return;
      void recordNativeFirstComposition("content_mode");
      await accept(await service.get(workspaceId, build.id, signal));
      if (!current()) return;
      await invalidatePublicationData(queryClient, {
        workspaceId,
        publicationId: result.publication_id,
        activities: ["draft"],
      });
      await prefetchPublicationEditor(queryClient, workspaceId, result.publication_id);
      if (current()) openDraft(result.publication_id);
    });
  }

  return {
    accounts,
    sets,
    voices,
    build,
    buildId,
    buildQuery,
    running,
    idea,
    setIdea,
    notes,
    setNotes,
    voiceId,
    setVoiceId,
    activeSetId: selected === null ? (effectiveSet?.id ?? "") : socialSetId,
    setSocialSetId,
    fullSelection,
    setSelected,
    accountIds,
    summarySetName,
    assets,
    setAssets,
    disabled,
    options,
    busy,
    uploading,
    selectingId,
    restoring,
    editingIdea,
    setEditingBuildId,
    error,
    attach,
    generate,
    choose,
    openDraft,
    cancelBuild: () => updateBuild("cancel"),
    retryBuild: () => updateBuild("retry"),
  };
}
