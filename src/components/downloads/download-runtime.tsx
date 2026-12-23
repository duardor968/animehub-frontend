"use client";

import { Button, toast, useOverlayState } from "@heroui/react";
import { Download } from "lucide-react";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ApiConnectionError,
  ApiResponseError,
  ApiTimeoutError,
  apiFetch,
} from "@/lib/api/client";
import type { components } from "@/lib/api/generated";
import { formatNumber, plural } from "@/lib/format";
import {
  ActivityToastBody,
  RequestTitle,
  activeStatuses,
  deliverableEpisodes,
  deliveredSentence,
  formatProgress,
  presentActivity,
  unfinishedStatuses,
  type Activity,
  type ActivityAction,
  type ResolvedEpisode,
  type SavedJob,
} from "./download-activity";
import {
  collectUrls,
  describeConfirmation,
  describeLinks,
  describeRequest,
  failedEpisodeNumbers,
  requestEpisodeCount,
  requestKey,
} from "./download-copy";
import {
  ClickNLoadError,
  describeApiError,
  describeClickNLoadError,
  describeMyJdError,
} from "./download-errors";
import { getEffectiveDestination, type DeviceProfile } from "./device-profile";
import { needsConfirmation, planDownloadDispatch } from "./download-policy";
import {
  loadActiveDownloadJobs,
  saveActiveDownloadJobs,
  type PersistedDownloadJob,
} from "./download-job-storage";
import type { MyJdDevice } from "./download-panels";
import type { RemoteDownloads } from "./use-remote-downloads";
import { hasRemoteSession } from "./remote-session";
import { hasSeenDesktopPromo, markDesktopPromoSeen } from "./desktop-release";
import { LazyOverlayBoundary, RetryableLazy } from "./lazy-overlay-boundary";
import type { RemoteHostSnapshot } from "./remote-downloads-host";
import type {
  AudioPreference,
  DownloadActivityStatus,
  DownloadDestination,
  DownloadPreferences,
  DownloadProviderId,
  DownloadRequest,
} from "./download-types";
import {
  MAX_JOB_EPISODES,
  jobPollInterval,
  preloadDownloadDrawer,
  type EpisodeLinks,
} from "./download-provider";

const loadDownloadDrawerComponent = () =>
  import("./download-drawer").then((module) => module.DownloadDrawer);
const loadDesktopPromoModalComponent = () =>
  import("./desktop-promo").then((module) => module.DesktopPromoModal);
const loadDownloadConfirmDialogComponent = () =>
  import("./download-confirm-dialog").then(
    (module) => module.DownloadConfirmDialog,
  );
const loadDownloadDockProgressComponent = () =>
  import("./download-progress").then((module) => module.DownloadDockProgress);
const loadRemoteDownloadsHostComponent = () =>
  import("./remote-downloads-host").then(
    (module) => module.RemoteDownloadsHost,
  );

type DownloadClientModule = typeof import("./download-client");
let cachedDownloadClient: DownloadClientModule | null = null;
async function loadDownloadClient(): Promise<DownloadClientModule> {
  if (cachedDownloadClient) return cachedDownloadClient;
  const loaded = await import("./download-client");
  cachedDownloadClient = loaded;
  return loaded;
}

/** The resolve endpoint accepts up to 50 episodes; more need a background job. */
const MAX_QUICK_EPISODES = 50;

type JobRequestBody =
  | components["schemas"]["AllDownloadJobRequestDto"]
  | components["schemas"]["RangeDownloadJobRequestDto"]
  | components["schemas"]["EpisodesDownloadJobRequestDto"];
type JobReceipt = components["schemas"]["DownloadJobReceiptDto"];
type JobData = components["schemas"]["DownloadJobDataDto"];
type ResolvedLinks = {
  data: { packageName: string; episodes: ResolvedEpisode[] };
};

/** The request may have reached the API (no answer, a server error or a
 *  rate limit): retrying with the same Idempotency-Key can't duplicate it. */
function outcomeUnknown(error: unknown) {
  return (
    error instanceof ApiConnectionError ||
    error instanceof TypeError ||
    (error instanceof ApiResponseError &&
      (error.status >= 500 || error.status === 429))
  );
}

/** A 4xx (other than a rate limit or a key conflict) fails the same way on
 *  every retry: the request itself is wrong. */
function retryable(error: unknown) {
  return !(
    error instanceof ApiResponseError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![408, 409, 422, 429].includes(error.status)
  );
}

function resolveLinks(
  request: DownloadRequest,
  { audio, providers }: DownloadPreferences,
  signal?: AbortSignal,
) {
  return apiFetch<ResolvedLinks>(
    `/anime/${encodeURIComponent(request.slug)}/downloads/resolve`,
    {
      method: "POST",
      signal,
      body: JSON.stringify({
        episodeNumbers: request.episodeNumbers,
        audio,
        providers,
        refresh: request.refresh,
      }),
    },
    true,
  );
}

function postJob(
  slug: string,
  body: string,
  key: string,
  { signal, timeoutMs }: { signal?: AbortSignal; timeoutMs?: number } = {},
) {
  return apiFetch<{ data: JobReceipt }>(
    `/anime/${encodeURIComponent(slug)}/download-jobs`,
    { method: "POST", signal, headers: { "idempotency-key": key }, body },
    true,
    { timeoutMs },
  );
}

/** A call on a job, authorized by its receipt's capability token. */
function jobApi<T>(receipt: SavedJob, path = "", method?: "POST") {
  return apiFetch<T>(
    `/download-jobs/${receipt.jobId}${path}`,
    { method, headers: { authorization: `Bearer ${receipt.accessToken}` } },
    true,
  );
}

/**
 * A job POST abandoned in flight (Cancel, or the 25 s deadline) may still
 * create the job. Repeating it with the same Idempotency-Key returns that job
 * (or creates it) with a token, so it can be cancelled instead of running
 * unseen. Best effort: nothing else depends on it.
 */
async function cancelAbandonedJob(slug: string, body: string, key: string) {
  try {
    const { data } = await postJob(slug, body, key, { timeoutMs: 30_000 });
    await apiFetch(
      `/download-jobs/${data.jobId}/cancel`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${data.accessToken}` },
      },
      true,
      { timeoutMs: 15_000 },
    );
  } catch {
    // The job (if any) expires on its own.
  }
}

/** A request that can't be expressed as a bounded job. */
class SelectionTooLargeError extends Error {}

/** How long an episode's resolved links are reused (the API keeps them at
 *  least 15 minutes). */
const EPISODE_LINKS_TTL = 10 * 60_000;

interface EpisodeLinksEntry {
  promise: Promise<EpisodeLinks | null>;
  value?: EpisodeLinks;
}

/** Resolved links depend on the audio and providers they were asked with. */
function episodeLinksKey(
  request: DownloadRequest,
  { audio, providers }: DownloadPreferences,
) {
  return `${requestKey(request)}|${audio}|${[...providers].sort().join(",")}`;
}

const selectedDeviceStorageKey = "animehub.myjd.device";

function requiresBackgroundJob(request: DownloadRequest) {
  if (request.all) return true;
  if (request.episodeNumbers)
    return request.episodeNumbers.length > MAX_QUICK_EPISODES;
  return request.from !== undefined && request.to !== undefined;
}

/** Body for POST /download-jobs. A selection is sent as its explicit list
 *  (scope EPISODES), never as a range, and a RANGE always has both bounds. */
function jobBody(
  request: DownloadRequest,
  preferences: DownloadPreferences,
): JobRequestBody {
  const common = { audio: preferences.audio, providers: preferences.providers };
  if (request.all) return { scope: "ALL", ...common };
  if (request.episodeNumbers) {
    const episodeNumbers = [...new Set(request.episodeNumbers)];
    if (episodeNumbers.length > MAX_JOB_EPISODES)
      throw new SelectionTooLargeError();
    return { scope: "EPISODES", episodeNumbers, ...common };
  }
  if (request.from === undefined || request.to === undefined)
    throw new SelectionTooLargeError();
  return {
    scope: "RANGE",
    from: Math.min(request.from, request.to),
    to: Math.max(request.from, request.to),
    ...common,
  };
}

/** A new activity for `request`; what isn't given starts empty. */
function newActivity(
  request: DownloadRequest,
  preferredAudio: AudioPreference,
  fields: Pick<Activity, "status" | "destination" | "isJob"> &
    Partial<Activity>,
): Activity {
  return {
    id: crypto.randomUUID(),
    key: requestKey(request),
    request,
    current: 0,
    total: requestEpisodeCount(request),
    packageName: request.title,
    episodes: [],
    preferredAudio,
    createdAt: Date.now(),
    ...fields,
  };
}

/** The links reached `via`: done, or partial while episodes failed (the job
 *  receipt stays so they can be retried). */
function delivered(
  activity: Activity,
  via: DownloadDestination,
): Partial<Activity> {
  const failed =
    failedEpisodeNumbers(deliverableEpisodes(activity, via)).length > 0 ||
    (!activity.onlyEpisodes && (activity.failedCount ?? 0) > 0);
  return {
    status: failed ? "partial" : "handed-off",
    deliveredVia: via,
    receipt: failed ? activity.receipt : undefined,
    deliveryFailed: false,
    failure: undefined,
    interrupted: false,
    copyBlocked: false,
    noLinks: false,
  };
}

const resumableStatuses = new Set<DownloadActivityStatus>([
  "processing",
  "ready",
  "waiting-device",
  "sending",
]);

/** What a reload needs to pick a background job up again. */
function persistable(activity: Activity): PersistedDownloadJob[] {
  const { id, request, receipt, destination, createdAt, current, total } =
    activity;
  if (!receipt || !resumableStatuses.has(activity.status)) return [];
  return [
    {
      id,
      request,
      receipt,
      destination,
      createdAt,
      current,
      total,
      deliveryAttempted: activity.deliveryAttempted === true,
      deliveryFailed: activity.deliveryFailed === true,
    },
  ];
}

function sessionStorageSafe(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function storeSession(key: string, value: string | null) {
  try {
    if (value === null) sessionStorageSafe()?.removeItem(key);
    else sessionStorageSafe()?.setItem(key, value);
  } catch {
    // Full or blocked: the live state still works.
  }
}

function findIn(list: Activity[], id: string | null | undefined) {
  return id ? list.find((activity) => activity.id === id) : undefined;
}

/** State plus a ref to its latest value, for work that outlives a render
 *  (requests, polls, toasts). */
function useStateRef<T>(initial: T) {
  const [value, setValue] = useState(initial);
  const ref = useRef(initial);
  const set = useCallback((next: T) => {
    ref.current = next;
    setValue(next);
  }, []);
  return [value, set, ref] as const;
}

/** What the drawer shows and, for devices or links, what it acts on. */
interface DrawerPanel {
  mode: "settings" | "devices" | "links";
  /** A download waiting for a device before it starts. */
  request?: DownloadRequest;
  activityId?: string;
}

const noop = () => undefined;
const idleRemote: RemoteDownloads = {
  devices: [],
  loaded: false,
  requests: [],
  status: () => "",
  brief: () => ({ state: "", name: "" }),
  preferred: "",
  target: null,
  chosenDeviceId: "",
  setChosenDeviceId: noop,
  choosePreferred: noop,
  busy: false,
  error: null,
  errorScope: "settings",
  profileRetry: null,
  clearError: noop,
  panel: null,
  setPanel: noop,
  selectedRequest: null,
  download: null,
  canRetry: false,
  start: noop,
  refresh: noop,
  link: noop,
  unlink: noop,
  cancel: noop,
  choose: noop,
  retry: noop,
  retryProfile: noop,
  view: noop,
  list: noop,
};

export interface DownloadRuntimeActions {
  openDownload: (request: DownloadRequest) => void;
  openSettings: () => void;
  chooseDestination: (destination: DownloadDestination, pcId?: string) => void;
  loadPcs: () => void;
  resolveEpisodeLinks: (
    request: DownloadRequest,
  ) => Promise<EpisodeLinks | null>;
  copyEpisodeLinks: (
    request: DownloadRequest,
    links: EpisodeLinks,
    provider?: DownloadProviderId,
  ) => void;
}

export interface DownloadRuntimeSnapshot {
  getRequestStatus: (
    request: DownloadRequest,
  ) => DownloadActivityStatus | undefined;
  cachedEpisodeLinks: (request: DownloadRequest) => EpisodeLinks | undefined;
  settingsPending: boolean;
  pcTarget: { id: string; name: string } | null;
  pcs: { id: string; name: string }[];
  dockButtons: ReactNode;
}

export function DownloadRuntime({
  preferences,
  preferencesRef,
  deviceProfile,
  deviceProfileRef,
  savePreferences,
  syncPreferences,
  onRegister,
  onSnapshot,
}: {
  preferences: DownloadPreferences;
  preferencesRef: { current: DownloadPreferences };
  deviceProfile: DeviceProfile;
  deviceProfileRef: { current: DeviceProfile };
  savePreferences: (next: DownloadPreferences) => void;
  syncPreferences: () => void;
  onRegister: (actions: DownloadRuntimeActions) => void;
  onSnapshot: (snapshot: DownloadRuntimeSnapshot) => void;
}) {
  const [activities, setActivities, activitiesRef] = useStateRef<Activity[]>(
    [],
  );
  const [dismissedIds, setDismissedIds, dismissedIdsRef] = useStateRef(
    new Set<string>(),
  );
  const [selectedDeviceId, setSelectedDeviceId, selectedDeviceIdRef] =
    useStateRef<string | null>(null);
  const [panel, setPanel, panelRef] = useStateRef<DrawerPanel>({
    mode: "settings",
  });
  const [devices, setDevices] = useState<MyJdDevice[]>([]);
  const [myJdConnected, setMyJdConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [devicesLoading, setDevicesLoading] = useState(false);

  // Lazy overlays and retry counters (incremented on ChunkLoadError retry).
  const [drawerLoaded, setDrawerLoaded] = useState(false);
  const [drawerReady, setDrawerReady] = useState(false);
  const [drawerAttempt, setDrawerAttempt] = useState(0);
  const [drawerErrored, setDrawerErrored] = useState(false);
  const [desktopPromoLoaded, setDesktopPromoLoaded] = useState(false);
  const [confirmAttempt, setConfirmAttempt] = useState(0);
  const [remoteActive, setRemoteActive] = useState(() => hasRemoteSession());
  const [remoteAttempt, setRemoteAttempt] = useState(0);
  const [remoteHost, setRemoteHost] = useState<RemoteHostSnapshot | null>(null);
  const [confirmRequest, setConfirmRequest] = useState<DownloadRequest | null>(
    null,
  );
  const confirmDialog = useOverlayState();
  const desktopPromoDialog = useOverlayState();

  const remote = remoteHost?.remote ?? idleRemote;
  const remoteRef = useRef<RemoteDownloads | null>(null);
  const pendingRemoteStartRef = useRef<{
    request: DownloadRequest;
    needDestination: () => void;
  } | null>(null);
  const pendingRemotePreferredRef = useRef<string | null>(null);
  const pendingRemoteRefreshRef = useRef(false);

  const onDrawerReady = useCallback(() => {
    setDrawerReady(true);
    setDrawerErrored(false);
  }, []);
  const toastIds = useRef(new Map<string, string>());
  const pollsRef = useRef(new Map<string, { timeout?: number }>());
  const deliveringRef = useRef(new Set<string>());
  const abortersRef = useRef(new Map<string, AbortController>());
  const episodeLinksRef = useRef(new Map<string, EpisodeLinksEntry>());
  const mountedRef = useRef(false);
  const drawerOpenRef = useRef(false);

  const drawer = useOverlayState({
    onOpenChange: (isOpen) => {
      const wasOpen = drawerOpenRef.current;
      drawerOpenRef.current = isOpen;
      if (isOpen || !wasOpen) return;
      const { mode, activityId } = panelRef.current;
      const activity = findIn(activitiesRef.current, activityId);
      if (!activity) return;
      // The links panel stood in for its activity's toast: bring it back.
      if (mode === "links") publishActivity(activity);
      // Closing the picker leaves the job recoverable from the dock button.
      else if (activity.status === "waiting-device")
        setActivityDismissed(activity.id, true);
    },
  });
  const { open: openDrawer, close: closeDrawer } = drawer;

  const remoteLinked = remote.devices.length > 0 || remote.target !== null;
  const remoteLinkedRef = useRef(remoteLinked);
  useLayoutEffect(() => {
    remoteLinkedRef.current = remoteLinked;
  }, [remoteLinked]);

  const handleRemoteSnapshot = useCallback((snapshot: RemoteHostSnapshot) => {
    remoteRef.current = snapshot.remote;
    setRemoteHost(snapshot);
    if (pendingRemotePreferredRef.current !== null) {
      const pcId = pendingRemotePreferredRef.current;
      pendingRemotePreferredRef.current = null;
      snapshot.remote.choosePreferred(pcId);
    }
    if (pendingRemoteRefreshRef.current) {
      pendingRemoteRefreshRef.current = false;
      snapshot.remote.refresh();
    }
    if (pendingRemoteStartRef.current) {
      const next = pendingRemoteStartRef.current;
      pendingRemoteStartRef.current = null;
      snapshot.remote.start(next.request, next.needDestination);
    }
  }, []);

  function maybeShowDesktopPromo() {
    if (!mountedRef.current) return;
    if (deviceProfileRef.current === "portable") return;
    if (remoteLinkedRef.current) return;
    if (hasSeenDesktopPromo()) return;
    markDesktopPromoSeen();
    setDesktopPromoLoaded(true);
    desktopPromoDialog.open();
  }

  function completeDelivery(activity: Activity, via: DownloadDestination) {
    const result = delivered(activity, via);
    updateActivity(activity.id, result);
    if (result.status === "handed-off") maybeShowDesktopPromo();
  }

  function showDrawer(next: DrawerPanel) {
    if (next.mode === "settings") setRemoteActive(true);
    setPanel(next);
    if (drawerErrored) {
      setDrawerErrored(false);
      setDrawerReady(false);
      setDrawerAttempt((n) => n + 1);
    }
    setDrawerLoaded(true);
    openDrawer();
  }

  function setActivityDismissed(id: string, dismissed: boolean) {
    if (dismissedIdsRef.current.has(id) === dismissed) return;
    const next = new Set(dismissedIdsRef.current);
    if (dismissed) next.add(id);
    else next.delete(id);
    setDismissedIds(next);
  }

  function replaceActivities(next: Activity[]) {
    if (!mountedRef.current) return;
    setActivities(next);
    const session = sessionStorageSafe();
    if (session) saveActiveDownloadJobs(session, next.flatMap(persistable));
  }

  function stopPolling(id: string) {
    window.clearTimeout(pollsRef.current.get(id)?.timeout);
    pollsRef.current.delete(id);
  }

  function closeToast(activityId: string) {
    const toastId = toastIds.current.get(activityId);
    if (!toastId) return;
    // Forget it first so the close callback treats this as programmatic.
    toastIds.current.delete(activityId);
    toast.close(toastId);
  }

  function removeActivity(id: string) {
    stopPolling(id);
    abortersRef.current.get(id)?.abort("user-cancel");
    abortersRef.current.delete(id);
    setActivityDismissed(id, false);
    closeToast(id);
    replaceActivities(
      activitiesRef.current.filter((activity) => activity.id !== id),
    );
  }

  /** Shows or updates the activity's single toast in place. */
  function publishActivity(activity: Activity) {
    if (!mountedRef.current) return;
    if (
      activeStatuses.has(activity.status) &&
      dismissedIdsRef.current.has(activity.id)
    )
      return;
    // While the device picker or the links panel is open, it is the UI for
    // this activity: no toast on top of (or under) the drawer.
    const shown = panelRef.current;
    if (
      drawerOpenRef.current &&
      shown.activityId === activity.id &&
      (shown.mode === "links" || activity.status === "waiting-device")
    ) {
      closeToast(activity.id);
      return;
    }
    setActivityDismissed(activity.id, false);
    const view = presentActivity(activity, {
      portable: deviceProfileRef.current === "portable",
    });
    const title = <RequestTitle request={activity.request} />;
    const existing = toastIds.current.get(activity.id);
    let toastId = existing ?? "";
    const options = {
      description: (
        <ActivityToastBody
          view={view}
          onAction={(action) => runAction(activity.id, action)}
        />
      ),
      variant: view.variant,
      isLoading: view.isLoading,
      timeout: view.timeout,
      onClose: () => {
        if (toastIds.current.get(activity.id) !== toastId) return;
        toastIds.current.delete(activity.id);
        const current = findIn(activitiesRef.current, activity.id);
        if (!current) return;
        // Unfinished work stays reachable from the dock button.
        if (unfinishedStatuses.has(current.status))
          setActivityDismissed(current.id, true);
        else removeActivity(current.id);
      },
    };
    toastId = existing
      ? toast.update(existing, title, options)
      : toast(title, options);
    toastIds.current.set(activity.id, toastId);
  }

  /** Brings an activity's toast back, even one the user closed. */
  function surface(activity: Activity) {
    setActivityDismissed(activity.id, false);
    publishActivity(activity);
  }

  function addActivity(activity: Activity) {
    replaceActivities([activity, ...activitiesRef.current]);
    publishActivity(activity);
  }

  /** Frees a request's key for a new attempt. A running one is surfaced
   *  instead, and nothing new starts. */
  function claimKey(key: string) {
    const existing = activitiesRef.current.find(
      (activity) => activity.key === key,
    );
    if (existing && activeStatuses.has(existing.status)) {
      surface(existing);
      return false;
    }
    if (existing) removeActivity(existing.id);
    return true;
  }

  function updateActivity(
    id: string,
    changes: Partial<Activity>,
    publish = true,
  ) {
    const existing = findIn(activitiesRef.current, id);
    if (!existing) return;
    const updated = { ...existing, ...changes };
    replaceActivities(
      activitiesRef.current.map((activity) =>
        activity.id === id ? updated : activity,
      ),
    );
    if (publish) publishActivity(updated);
  }

  function chooseDestination(destination: DownloadDestination, pcId?: string) {
    syncPreferences();
    savePreferences({ ...preferencesRef.current, destination });
    if (pcId) {
      if (remoteRef.current) remoteRef.current.choosePreferred(pcId);
      else {
        pendingRemotePreferredRef.current = pcId;
        setRemoteActive(true);
      }
    }
  }

  function loadPcs() {
    if (!hasRemoteSession()) return;
    if (remoteRef.current) remoteRef.current.refresh();
    else {
      pendingRemoteRefreshRef.current = true;
      setRemoteActive(true);
    }
  }

  function rememberDevice(deviceId: string | null) {
    setSelectedDeviceId(deviceId);
    storeSession(selectedDeviceStorageKey, deviceId);
  }

  /** Drops the MyJDownloader session here, whatever the API answers. */
  async function dropMyJd(error: string | null) {
    const client = await loadDownloadClient();
    await client.disconnectMyJd().catch(() => undefined);
    setMyJdConnected(false);
    setDevices([]);
    setDeviceError(error);
  }

  async function refreshDevices(keepError = false) {
    const client = await loadDownloadClient();
    if (!client.isMyJdConnected()) {
      setMyJdConnected(false);
      setDevices([]);
      return;
    }
    setDevicesLoading(true);
    if (!keepError) setDeviceError(null);
    try {
      setDevices(await client.listMyJdDevices());
      setMyJdConnected(true);
    } catch (error) {
      await dropMyJd(describeMyJdError(error));
    } finally {
      setDevicesLoading(false);
    }
  }

  function showDevicePanel(
    target: Pick<DrawerPanel, "request" | "activityId">,
    error?: string,
  ) {
    setDeviceError(error ?? null);
    showDrawer({ mode: "devices", ...target });
    void loadDownloadClient()
      .then((client) => {
        const connected = client.isMyJdConnected();
        setMyJdConnected(connected);
        if (connected) void refreshDevices(Boolean(error));
      })
      .catch(() => {});
  }

  function requestDevice(activityId: string, error?: string) {
    showDevicePanel({ activityId }, error);
    updateActivity(activityId, {
      status: "waiting-device",
      destination: "MYJD",
      failure: undefined,
    });
  }

  function showLinks(activityId: string) {
    closeToast(activityId);
    showDrawer({ mode: "links", activityId });
  }

  function openSettings() {
    showDrawer({ mode: "settings" });
  }

  /** Sends the links to the activity's destination (set it before). */
  async function deliver(id: string, deviceId?: string) {
    const activity = findIn(activitiesRef.current, id);
    if (!activity) return;
    const { destination } = activity;
    const urls = collectUrls(deliverableEpisodes(activity));
    if (!urls.length) {
      updateActivity(id, {
        receipt: activity.status === "partial" ? activity.receipt : undefined,
        status: "error",
        noLinks: true,
      });
      return;
    }
    if (deliveringRef.current.has(id)) return;

    if (destination === "COPY") {
      // A closed toast hid the work; it didn't allow overwriting the
      // clipboard unannounced. The links wait for an explicit copy.
      if (dismissedIdsRef.current.has(id)) {
        updateActivity(id, { status: "ready" });
        return;
      }
      const client = cachedDownloadClient ?? (await loadDownloadClient());
      if (await client.copyLinks(urls)) completeDelivery(activity, "COPY");
      else
        updateActivity(id, {
          status: "ready",
          copyBlocked: true,
          failure: undefined,
        });
      return;
    }

    deliveringRef.current.add(id);
    let client: DownloadClientModule;
    try {
      client = cachedDownloadClient ?? (await loadDownloadClient());
    } catch {
      deliveringRef.current.delete(id);
      return;
    }
    const device = deviceId ?? selectedDeviceIdRef.current;
    if (destination === "MYJD" && (!device || !client.isMyJdConnected())) {
      deliveringRef.current.delete(id);
      requestDevice(id);
      return;
    }
    updateActivity(id, {
      status: "sending",
      deliveryAttempted: true,
      deliveryFailed: false,
      failure: undefined,
      interrupted: false,
    });
    try {
      await (destination === "MYJD" && device
        ? client.sendToMyJd(device, activity.packageName, urls)
        : client.sendToClickNLoad(activity.packageName, urls));
    } catch (error) {
      if (destination === "MYJD") {
        if (deviceProfileRef.current === "portable") rememberDevice(null);
        updateActivity(
          id,
          { deliveryFailed: true, deliveryAttempted: false },
          false,
        );
        requestDevice(id, describeMyJdError(error));
      } else {
        // A refused connection proves nothing was delivered; a lost reply
        // after sending stays "attempted" so a reload warns about duplicates.
        const uncertain =
          error instanceof ClickNLoadError && error.maybeDelivered;
        updateActivity(id, {
          status: "ready",
          failure: describeClickNLoadError(error),
          deliveryFailed: !uncertain,
          deliveryAttempted: uncertain,
        });
      }
      return;
    } finally {
      deliveringRef.current.delete(id);
    }
    completeDelivery(activity, destination);
  }

  async function pollJob(id: string, receipt: SavedJob, deferDelivery = false) {
    stopPolling(id);
    const session: { timeout?: number } = {};
    pollsRef.current.set(id, session);
    const live = () => pollsRef.current.get(id) === session;
    const pollIn = (delay: number) => {
      if (live()) session.timeout = window.setTimeout(() => void poll(), delay);
    };
    const end = (changes: Partial<Activity>) => {
      stopPolling(id);
      updateActivity(id, { receipt: undefined, ...changes });
    };
    const expired = () => Date.parse(receipt.expiresAt) <= Date.now();

    async function poll() {
      if (!live()) return;
      if (expired())
        return end({
          status: "error",
          failure: {
            title: "La descarga caducó",
            detail: "Vuelve a iniciarla para obtener enlaces actuales.",
          },
        });
      try {
        const { data: job } = await jobApi<{
          data: Omit<JobData, "episodes"> & { episodes: ResolvedEpisode[] };
        }>(receipt);
        if (!live()) return;
        const finished = !["QUEUED", "RUNNING"].includes(job.status);
        updateActivity(
          id,
          {
            status: "processing",
            reconnecting: false,
            restored: false,
            current: job.completedItems + job.failedItems,
            total: job.totalItems,
            episodes: job.episodes,
            packageName: job.packageName,
            failedCount: job.failedItems,
          },
          !finished,
        );
        if (!finished) return pollIn(jobPollInterval(job.totalItems));
        stopPolling(id);
        if (job.status === "CANCELLED")
          return end({ status: "cancelled", cancelling: false });
        const activity = findIn(activitiesRef.current, id);
        if (
          deferDelivery &&
          activity &&
          collectUrls(deliverableEpisodes(activity)).length > 0
        ) {
          updateActivity(id, {
            status: "ready",
            retrying: false,
            interrupted:
              activity.deliveryAttempted === true &&
              activity.deliveryFailed !== true,
          });
          return;
        }
        updateActivity(id, { retrying: false }, false);
        await deliver(id);
      } catch (error) {
        if (!live()) return;
        const status = error instanceof ApiResponseError ? error.status : 0;
        if (status === 401 || status === 404 || expired())
          return end({
            status: "error",
            failure: {
              title: "La descarga ya no está disponible",
              detail:
                "La autorización caducó. Vuelve a iniciar la descarga para continuar.",
            },
          });
        const retryAfter =
          error instanceof ApiResponseError ? (error.retryAfterMs ?? 0) : 0;
        if (status === 429) {
          const current = findIn(activitiesRef.current, id);
          if (current?.reconnecting)
            updateActivity(id, { reconnecting: false });
          return pollIn(
            Math.max(retryAfter, jobPollInterval(current?.total ?? 0)),
          );
        }
        updateActivity(id, { status: "processing", reconnecting: true });
        pollIn(Math.max(retryAfter, 3_000));
      }
    }

    await poll();
  }

  async function startOperation(
    next: DownloadRequest,
    options: {
      destination?: DownloadDestination;
      preferredDeviceId?: string;
      /** Repeats an earlier job POST whose outcome is unknown. */
      idempotencyKey?: string;
    } = {},
  ) {
    const snapshot = preferencesRef.current;
    if (!claimKey(requestKey(next))) return;
    const activity = newActivity(next, snapshot.audio, {
      status: "resolving",
      destination:
        options.destination ??
        getEffectiveDestination(deviceProfileRef.current, snapshot.destination),
      isJob: requiresBackgroundJob(next),
    });
    const { id } = activity;
    let idempotencyKey = options.idempotencyKey ?? crypto.randomUUID();
    let jobRequest: string | null = null;
    const controller = new AbortController();
    const { signal } = controller;
    const deadline = window.setTimeout(
      () =>
        controller.abort(
          new DOMException("Resolve deadline exceeded", "TimeoutError"),
        ),
      25_000,
    );
    abortersRef.current.set(id, controller);
    addActivity(activity);
    try {
      if (activity.isJob) {
        const body = JSON.stringify(jobBody(next, snapshot));
        jobRequest = body;
        const response = await postJob(next.slug, body, idempotencyKey, {
          signal,
        }).catch((error: unknown) => {
          if (
            !(error instanceof ApiResponseError) ||
            (error.status !== 409 && error.status !== 422)
          )
            throw error;
          idempotencyKey = crypto.randomUUID();
          return postJob(next.slug, body, idempotencyKey, { signal });
        });
        abortersRef.current.delete(id);
        const { missingEpisodeNumbers, ...receipt } = response.data;
        updateActivity(id, {
          receipt,
          status: "processing",
          missingNumbers: missingEpisodeNumbers?.length
            ? missingEpisodeNumbers
            : undefined,
        });
        void pollJob(id, receipt);
        return;
      }
      const { data } = await resolveLinks(next, snapshot, signal);
      abortersRef.current.delete(id);
      updateActivity(
        id,
        {
          packageName: data.packageName,
          episodes: data.episodes,
          current: data.episodes.length,
        },
        false,
      );
      await deliver(id, options.preferredDeviceId);
    } catch (error) {
      abortersRef.current.delete(id);
      const cancelled = signal.aborted && signal.reason === "user-cancel";
      if (jobRequest && (cancelled || error instanceof ApiTimeoutError))
        void cancelAbandonedJob(next.slug, jobRequest, idempotencyKey);
      if (cancelled) {
        updateActivity(id, { status: "cancelled" });
        return;
      }
      const tooLarge = error instanceof SelectionTooLargeError;
      updateActivity(id, {
        status: "error",
        retryable: !tooLarge && retryable(error),
        retryKey:
          jobRequest && outcomeUnknown(error) ? idempotencyKey : undefined,
        failure: tooLarge
          ? {
              title: "Selección demasiado grande",
              detail: `Puedes enviar hasta ${formatNumber(MAX_JOB_EPISODES)} episodios a la vez. Usa «Descargar todo» o un rango.`,
            }
          : describeApiError(error),
      });
    } finally {
      window.clearTimeout(deadline);
    }
  }

  async function preparePortableDownload(
    next: DownloadRequest,
    deviceId: string,
  ) {
    setDevicesLoading(true);
    try {
      const client = await loadDownloadClient();
      const available = await client.listMyJdDevices();
      setDevices(available);
      if (available.some((device) => device.id === deviceId)) {
        void startOperation(next, {
          destination: "MYJD",
          preferredDeviceId: deviceId,
        });
        return;
      }
      rememberDevice(null);
      showDevicePanel(
        { request: next },
        "El dispositivo guardado ya no está disponible. Elige otro.",
      );
    } catch (error) {
      const message = describeMyJdError(error);
      await dropMyJd(message);
      showDevicePanel({ request: next }, message);
    } finally {
      setDevicesLoading(false);
    }
  }

  function dispatchDownload(next: DownloadRequest) {
    if (preferencesRef.current.destination === "DESKTOP") {
      if (remoteRef.current) remoteRef.current.start(next, openSettings);
      else {
        pendingRemoteStartRef.current = {
          request: next,
          needDestination: openSettings,
        };
        setRemoteActive(true);
      }
      return;
    }
    void loadDownloadClient()
      .then((client) => {
        const plan = planDownloadDispatch({
          profile: deviceProfileRef.current,
          storedDestination: preferencesRef.current.destination,
          myJdConnected: client.isMyJdConnected(),
          selectedDeviceId: selectedDeviceIdRef.current,
        });
        if (plan.action === "configure-myjd")
          showDevicePanel({ request: next });
        else if (plan.preferredDeviceId)
          void preparePortableDownload(next, plan.preferredDeviceId);
        else void startOperation(next, { destination: plan.destination });
      })
      .catch(() => {
        toast.danger("No se pudo iniciar la descarga", {
          description: "Comprueba tu conexión e inténtalo de nuevo.",
        });
      });
  }

  function openDownload(next: DownloadRequest) {
    syncPreferences();
    preloadDownloadDrawer();
    const running = activitiesRef.current.find(
      (activity) =>
        preferencesRef.current.destination !== "DESKTOP" &&
        activity.key === requestKey(next) &&
        activeStatuses.has(activity.status),
    );
    if (running) surface(running);
    else if (
      needsConfirmation(
        next,
        getEffectiveDestination(
          deviceProfileRef.current,
          preferencesRef.current.destination,
        ),
      )
    ) {
      setConfirmRequest(next);
      confirmDialog.open();
    } else dispatchDownload(next);
  }

  async function cancelActivity(id: string) {
    const activity = findIn(activitiesRef.current, id);
    if (!activity) return;
    const controller = abortersRef.current.get(id);
    if (controller) return controller.abort("user-cancel");
    const { receipt } = activity;
    if (!receipt || activity.cancelling) return;
    updateActivity(id, { cancelling: true });
    try {
      const response = await jobApi<{ data: Pick<JobData, "status"> }>(
        receipt,
        "/cancel",
        "POST",
      );
      const current = findIn(activitiesRef.current, id);
      if (!current) return;
      if (
        response.data?.status === "CANCELLED" &&
        current.status === "processing"
      ) {
        stopPolling(id);
        updateActivity(id, {
          receipt: undefined,
          status: "cancelled",
          cancelling: false,
        });
        return;
      }
      const stillPolling = current.status === "processing";
      updateActivity(id, { cancelling: false }, stillPolling);
      if (stillPolling && current.receipt) void pollJob(id, current.receipt);
    } catch (error) {
      const current = findIn(activitiesRef.current, id);
      if (!current) return;
      updateActivity(
        id,
        { cancelling: false },
        current.status === "processing",
      );
      toast.danger(<RequestTitle request={activity.request} />, {
        description: `No se pudo cancelar. ${describeApiError(error).detail}`,
        timeout: 8_000,
      });
    }
  }

  async function retryFailed(id: string) {
    const activity = findIn(activitiesRef.current, id);
    if (!activity) return;
    const failed = failedEpisodeNumbers(deliverableEpisodes(activity));
    const { receipt } = activity;
    if (receipt) {
      updateActivity(id, { retrying: true });
      try {
        await jobApi(receipt, "/retry", "POST");
        updateActivity(id, {
          status: "processing",
          onlyEpisodes: failed.length ? failed : undefined,
          deliveredVia: undefined,
          current: 0,
        });
        void pollJob(id, receipt);
      } catch (error) {
        updateActivity(id, { retrying: false });
        toast.danger(<RequestTitle request={activity.request} />, {
          description: `No se pudo reintentar. ${describeApiError(error).detail}`,
          timeout: 8_000,
        });
      }
      return;
    }
    if (!failed.length) return;
    removeActivity(id);
    const { slug, title } = activity.request;
    void startOperation(
      { slug, title, episodeNumbers: failed, refresh: true },
      { destination: activity.deliveredVia ?? activity.destination },
    );
  }

  function markCopied(id: string) {
    const activity = findIn(activitiesRef.current, id);
    if (
      activity &&
      (unfinishedStatuses.has(activity.status) || activity.noLinks)
    )
      completeDelivery(activity, "COPY");
  }

  async function copyActivityLinks(id: string) {
    const activity = findIn(activitiesRef.current, id);
    const episodes = activity ? deliverableEpisodes(activity, "COPY") : [];
    const urls = collectUrls(episodes);
    if (!activity || !urls.length) return;
    const client = cachedDownloadClient ?? (await loadDownloadClient());
    if (!(await client.copyLinks(urls))) return showLinks(id);
    if (unfinishedStatuses.has(activity.status) || activity.noLinks) {
      markCopied(id);
      if (drawerOpenRef.current && panelRef.current.activityId === id)
        closeDrawer();
      return;
    }
    toast.success(<RequestTitle request={activity.request} />, {
      description: deliveredSentence(episodes, "COPY", activity.provider),
      timeout: 4_000,
    });
  }

  function cachedEpisodeLinks(request: DownloadRequest) {
    return episodeLinksRef.current.get(
      episodeLinksKey(request, preferencesRef.current),
    )?.value;
  }

  function resolveEpisodeLinks(request: DownloadRequest) {
    // Warm up download-client so a subsequent copyEpisodeLinks stays inside
    // the user's click gesture.
    void loadDownloadClient().catch(() => {});
    const snapshot = preferencesRef.current;
    const key = episodeLinksKey(request, snapshot);
    const cache = episodeLinksRef.current;
    const cached = cache.get(key);
    if (cached) return cached.promise;
    const forget = () => {
      if (cache.get(key) === entry) cache.delete(key);
    };
    const fail = (changes: Partial<Activity>) => {
      forget();
      if (claimKey(requestKey(request)))
        addActivity(
          newActivity(request, snapshot.audio, {
            status: "error",
            destination: "COPY",
            isJob: false,
            ...changes,
          }),
        );
      return null;
    };
    const entry: EpisodeLinksEntry = {
      promise: resolveLinks(request, snapshot).then(
        ({ data }) => {
          const episode = data.episodes[0];
          if (!episode?.links.length) return fail({ noLinks: true });
          entry.value = { packageName: data.packageName, episode };
          return entry.value;
        },
        (error: unknown) =>
          fail({
            failure: describeApiError(error),
            retryable: retryable(error),
          }),
      ),
    };
    cache.set(key, entry);
    window.setTimeout(forget, EPISODE_LINKS_TTL);
    return entry.promise;
  }

  function copyEpisodeLinks(
    request: DownloadRequest,
    links: EpisodeLinks,
    provider?: DownloadProviderId,
  ) {
    if (!claimKey(requestKey(request))) return;
    const episode = provider
      ? {
          ...links.episode,
          links: links.episode.links.filter(
            (link) => link.provider === provider,
          ),
        }
      : links.episode;
    const activity = newActivity(request, preferencesRef.current.audio, {
      status: "ready",
      current: 1,
      packageName: links.packageName,
      episodes: [episode],
      destination: "COPY",
      isJob: false,
      provider,
    });
    replaceActivities([activity, ...activitiesRef.current]);
    void deliver(activity.id);
  }

  function runAction(id: string, action: ActivityAction) {
    const activity = findIn(activitiesRef.current, id);
    if (!activity) return;
    switch (action) {
      case "cancel":
        return void cancelActivity(id);
      case "deliver":
        return void deliver(id);
      case "copy":
        return void copyActivityLinks(id);
      case "show-links":
        return showLinks(id);
      case "use-myjd":
      case "use-cnl":
        updateActivity(
          id,
          { destination: action === "use-myjd" ? "MYJD" : "CNL" },
          false,
        );
        return void deliver(id);
      case "choose-device":
        return requestDevice(id);
      case "retry":
        removeActivity(id);
        return void startOperation(activity.request, {
          idempotencyKey: activity.retryKey,
        });
      case "retry-failed":
        return void retryFailed(id);
      case "preferences":
        return openSettings();
    }
  }

  function reopenDismissed(id: string) {
    const activity = findIn(activitiesRef.current, id);
    if (activity?.status === "waiting-device") {
      setActivityDismissed(id, false);
      requestDevice(id);
    } else if (activity) surface(activity);
  }

  async function connect(email: string, password: string) {
    if (connecting) return;
    setDeviceError(null);
    setConnecting(true);
    try {
      const client = await loadDownloadClient();
      setDevices(await client.connectMyJd(email, password));
      setMyJdConnected(true);
    } catch (error) {
      await dropMyJd(describeMyJdError(error));
    } finally {
      setConnecting(false);
    }
  }

  function sendDevice(deviceId: string) {
    const portable = deviceProfileRef.current === "portable";
    const { request } = panel;
    const activity = findIn(activitiesRef.current, panel.activityId);
    if (activity && !["waiting-device", "ready"].includes(activity.status))
      return;
    if (portable || request) rememberDevice(deviceId);
    if (request) {
      closeDrawer();
      void startOperation(request, {
        destination: "MYJD",
        preferredDeviceId: deviceId,
      });
      return;
    }
    if (!activity) {
      if (portable) closeDrawer();
      return;
    }
    closeDrawer();
    updateActivity(activity.id, { destination: "MYJD" }, false);
    void deliver(activity.id, deviceId);
  }

  function chooseAlternative(destination: "COPY" | "CNL") {
    const { request, activityId } = panel;
    if (request) {
      closeDrawer();
      void startOperation(request, { destination });
      return;
    }
    if (!activityId) return;
    updateActivity(activityId, { destination }, false);
    if (destination === "COPY") return void copyActivityLinks(activityId);
    closeDrawer();
    void deliver(activityId);
  }

  async function resetMyJd() {
    await dropMyJd(null);
    rememberDevice(null);
  }

  const restoreJobs = useEffectEvent(() => {
    const session = sessionStorageSafe();
    setSelectedDeviceId(session?.getItem(selectedDeviceStorageKey) ?? null);
    if (hasRemoteSession()) setRemoteActive(true);
    const restored = (session ? loadActiveDownloadJobs(session) : []).map(
      (job) =>
        newActivity(job.request, preferencesRef.current.audio, {
          id: job.id,
          status: "processing",
          current: job.current,
          total: job.total,
          receipt: job.receipt,
          destination: job.destination,
          createdAt: job.createdAt,
          isJob: true,
          restored: true,
          deliveryAttempted: job.deliveryAttempted,
          deliveryFailed: job.deliveryFailed,
        }),
    );
    if (!restored.length) return;
    replaceActivities(restored);
    for (const activity of restored) {
      publishActivity(activity);
      void pollJob(activity.id, activity.receipt as SavedJob, true);
    }
  });

  useLayoutEffect(() => {
    mountedRef.current = true;
    let active = true;
    queueMicrotask(() => {
      if (active) restoreJobs();
    });
    const polls = pollsRef.current;
    const aborters = abortersRef.current;
    const toasts = toastIds.current;
    return () => {
      active = false;
      mountedRef.current = false;
      polls.forEach((poll) => window.clearTimeout(poll.timeout));
      polls.clear();
      aborters.forEach((controller) => controller.abort());
      aborters.clear();
      const open = [...toasts.values()];
      toasts.clear();
      open.forEach((toastId) => toast.close(toastId));
    };
  }, []);

  const latestActionsRef = useRef<DownloadRuntimeActions>({
    openDownload,
    openSettings,
    chooseDestination,
    loadPcs,
    resolveEpisodeLinks,
    copyEpisodeLinks,
  });
  useLayoutEffect(() => {
    latestActionsRef.current = {
      openDownload,
      openSettings,
      chooseDestination,
      loadPcs,
      resolveEpisodeLinks,
      copyEpisodeLinks,
    };
  });

  useLayoutEffect(() => {
    onRegister({
      openDownload: (req) => latestActionsRef.current.openDownload(req),
      openSettings: () => latestActionsRef.current.openSettings(),
      chooseDestination: (dest, pcId) =>
        latestActionsRef.current.chooseDestination(dest, pcId),
      loadPcs: () => latestActionsRef.current.loadPcs(),
      resolveEpisodeLinks: (req) =>
        latestActionsRef.current.resolveEpisodeLinks(req),
      copyEpisodeLinks: (req, links, provider) =>
        latestActionsRef.current.copyEpisodeLinks(req, links, provider),
    });
  }, [onRegister]);

  function getRequestStatus(request: DownloadRequest) {
    const key = requestKey(request);
    if (
      preferences.destination === "DESKTOP" &&
      remote.busy &&
      remote.download &&
      requestKey(remote.download) === key
    )
      return "sending";
    return activities.find((activity) => activity.key === key)?.status;
  }

  const portable = deviceProfile === "portable";
  const effectiveDestination = getEffectiveDestination(
    deviceProfile,
    preferences.destination,
  );
  const target = findIn(activities, panel.activityId);
  const targetRequest = panel.request ?? target?.request;
  const confirmation = confirmRequest &&
    effectiveDestination !== "COPY" && {
      request: confirmRequest,
      ...describeConfirmation(
        confirmRequest,
        effectiveDestination,
        preferences.providers,
      ),
    };

  const settingsPending =
    drawerLoaded &&
    !drawerReady &&
    !drawerErrored &&
    drawer.isOpen &&
    panel.mode === "settings";

  const pendingActivities = activities.filter(
    (activity) =>
      dismissedIds.has(activity.id) && unfinishedStatuses.has(activity.status),
  );
  const firstPending = pendingActivities[0];
  const pendingCountLabel = plural(
    pendingActivities.length,
    "descarga pendiente",
    "descargas pendientes",
  );
  const dockButtons =
    firstPending || remoteHost?.pendingButton ? (
      <>
        {firstPending && (
          <Button
            variant="secondary"
            className="pointer-events-auto max-w-full"
            onPress={() => reopenDismissed(firstPending.id)}
            aria-label={
              pendingActivities.length === 1
                ? `Mostrar descarga: ${describeRequest(firstPending.request)}`
                : `Mostrar ${pendingCountLabel}`
            }
          >
            <DockIcon activity={firstPending} />
            <span className="min-w-0 truncate">
              {pendingActivities.length > 1
                ? pendingCountLabel
                : dockLabel(firstPending, portable)}
            </span>
          </Button>
        )}
        {remoteHost?.pendingButton}
      </>
    ) : null;

  const remoteTargetId = remote.target?.id ?? null;
  const remoteTargetName = remote.target?.name ?? null;
  const pcTarget = useMemo(
    () =>
      remoteTargetId !== null && remoteTargetName !== null
        ? { id: remoteTargetId, name: remoteTargetName }
        : null,
    [remoteTargetId, remoteTargetName],
  );

  const remotePendingRequest = remote.requests.find(
    (r) => r.status === "pending",
  );
  const remotePendingKey = remotePendingRequest
    ? `${remotePendingRequest.id}:${remotePendingRequest.status}`
    : null;

  useEffect(() => {
    onSnapshot({
      getRequestStatus,
      cachedEpisodeLinks,
      settingsPending,
      pcTarget,
      pcs: remote.devices,
      dockButtons,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    onSnapshot,
    activities,
    dismissedIds,
    preferences,
    portable,
    settingsPending,
    pcTarget,
    remote.devices,
    remote.busy,
    remote.download,
    remotePendingKey,
  ]);

  return (
    <>
      {remoteActive && (
        <LazyOverlayBoundary
          resetKey={remoteAttempt}
          onError={(_error, retry) => {
            pendingRemoteStartRef.current = null;
            toast.danger("No se pudo conectar con AnimeHub para PC", {
              description: "Comprueba tu conexión e inténtalo de nuevo.",
              actionProps: {
                children: "Reintentar",
                onPress: () => {
                  setRemoteAttempt((n) => n + 1);
                  retry();
                },
              },
            });
          }}
        >
          <RetryableLazy
            load={loadRemoteDownloadsHostComponent}
            attempt={remoteAttempt}
            componentProps={{
              settingsOpen: drawer.isOpen && panel.mode === "settings",
              openPreferences: openSettings,
              onSnapshot: handleRemoteSnapshot,
            }}
          />
        </LazyOverlayBoundary>
      )}
      {confirmation && (
        <LazyOverlayBoundary
          resetKey={confirmAttempt}
          onError={(_error, retry) => {
            const failedRequest = confirmation.request;
            confirmDialog.close();
            toast.danger("No se pudo abrir la confirmación", {
              description: "Comprueba tu conexión e inténtalo de nuevo.",
              actionProps: {
                children: "Reintentar",
                onPress: () => {
                  setConfirmAttempt((n) => n + 1);
                  retry();
                  setConfirmRequest(failedRequest);
                  confirmDialog.open();
                },
              },
            });
          }}
        >
          <RetryableLazy
            load={loadDownloadConfirmDialogComponent}
            attempt={confirmAttempt}
            componentProps={{
              isOpen: confirmDialog.isOpen,
              onOpenChange: confirmDialog.setOpen,
              heading: confirmation.heading,
              body: confirmation.body,
              onConfirm: () => dispatchDownload(confirmation.request),
            }}
          />
        </LazyOverlayBoundary>
      )}
      {desktopPromoLoaded && (
        <LazyOverlayBoundary
          onError={() => {
            desktopPromoDialog.close();
            setDesktopPromoLoaded(false);
          }}
        >
          <RetryableLazy
            load={loadDesktopPromoModalComponent}
            attempt={0}
            componentProps={{
              isOpen: desktopPromoDialog.isOpen,
              onOpenChange: desktopPromoDialog.setOpen,
            }}
          />
        </LazyOverlayBoundary>
      )}
      {drawerLoaded && (
        <LazyOverlayBoundary
          resetKey={drawerAttempt}
          onError={(_error, retry) => {
            setDrawerErrored(true);
            setDrawerReady(false);
            closeDrawer();
            toast.danger("No se pudo abrir la ventana", {
              description: "Comprueba tu conexión e inténtalo de nuevo.",
              actionProps: {
                children: "Reintentar",
                onPress: () => {
                  setDrawerErrored(false);
                  setDrawerReady(false);
                  setDrawerAttempt((n) => n + 1);
                  retry();
                  openDrawer();
                },
              },
            });
          }}
        >
          <RetryableLazy
            load={loadDownloadDrawerComponent}
            attempt={drawerAttempt}
            componentProps={{
              state: drawer,
              onReady: onDrawerReady,
              title:
                panel.mode === "settings"
                  ? "Preferencias de descarga"
                  : panel.mode === "links"
                    ? "Enlaces de descarga"
                    : myJdConnected
                      ? "Elegir dispositivo"
                      : "Conectar MyJDownloader",
              summary: targetRequest
                ? describeRequest(targetRequest) +
                  (panel.mode === "links" && target
                    ? ` · ${describeLinks(deliverableEpisodes(target))}`
                    : "")
                : null,
              content:
                panel.mode === "settings"
                  ? {
                      mode: "settings",
                      props: {
                        preferences,
                        savePreferences,
                        portable,
                        effectiveDestination,
                        selectedDeviceName:
                          devices.find(
                            (device) => device.id === selectedDeviceId,
                          )?.name ??
                          (selectedDeviceId ? "Dispositivo recordado" : null),
                        myJdConnected,
                        openDeviceSettings: () => showDevicePanel({}),
                        remote: {
                          ...remote,
                          view: (id) => {
                            closeDrawer();
                            remote.view(id);
                          },
                        },
                      },
                    }
                  : panel.mode === "links"
                    ? {
                        mode: "links",
                        props: {
                          urls: target
                            ? collectUrls(deliverableEpisodes(target, "COPY"))
                            : [],
                          onCopied: () => target && markCopied(target.id),
                        },
                      }
                    : {
                        mode: "devices",
                        props: {
                          portable,
                          connected: myJdConnected,
                          connecting,
                          devices,
                          devicesLoading,
                          deviceError,
                          hasTarget: Boolean(targetRequest),
                          deliveryPending: target?.status === "sending",
                          onConnect: (email, password) =>
                            void connect(email, password),
                          onRefresh: () => void refreshDevices(),
                          onReset: () => void resetMyJd(),
                          onSelectDevice: sendDevice,
                          onCopyInstead: () => chooseAlternative("COPY"),
                          onUseClickNLoad: () => chooseAlternative("CNL"),
                        },
                      },
            }}
          />
        </LazyOverlayBoundary>
      )}
    </>
  );
}

/** The dock names the job with the same words as its toast. */
function dockLabel(activity: Activity, portable: boolean) {
  const view = presentActivity(activity, { portable });
  return view.progress
    ? `${view.title} · ${formatProgress(view.progress.current, view.progress.total)}`
    : view.title;
}

function DockIcon({ activity }: { activity: Activity }) {
  if (activity.status === "processing" && activity.total > 0) {
    return (
      <LazyOverlayBoundary fallback={<Download aria-hidden="true" />}>
        <RetryableLazy
          load={loadDownloadDockProgressComponent}
          attempt={0}
          fallback={<Download aria-hidden="true" />}
          componentProps={{
            current: activity.current,
            total: activity.total,
          }}
        />
      </LazyOverlayBoundary>
    );
  }
  return <Download aria-hidden="true" />;
}
