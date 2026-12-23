"use client";

import { toast } from "@heroui/react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  getDeviceProfile,
  getEffectiveDestination,
  type DeviceProfile,
} from "./device-profile";
import type { ResolvedEpisode } from "./download-activity";
import type {
  DownloadRuntime,
  DownloadRuntimeActions,
  DownloadRuntimeState,
} from "./download-runtime";
import {
  activeDownloadJobsStorageKey,
  requestKey,
  type DownloadActivityStatus,
  type DownloadDestination,
  type DownloadPreferences,
  type DownloadProviderId,
  type DownloadRequest,
} from "./download-types";
import { hasRemoteSession } from "./remote-session";

// Everything that downloads (jobs, toasts, drawers, MyJDownloader, the linked
// PCs) loads in one piece on its first use: most page views never need it.
const loadRuntime = () =>
  import("./download-runtime").then((module) => module.DownloadRuntime);
/** Starts fetching it ahead of a likely use (hover/focus). */
export function preloadDownloads() {
  void loadRuntime().catch(() => {});
}

/** Largest explicit list a job accepts (scope EPISODES). */
export const MAX_JOB_EPISODES = 5_000;

/** Poll less often as a job grows: every poll returns all its items. */
export function jobPollInterval(totalItems: number) {
  if (totalItems > 500) return 5_000;
  if (totalItems > 200) return 3_000;
  if (totalItems > 50) return 2_000;
  return 1_250;
}

export interface EpisodeLinks {
  packageName: string;
  episode: ResolvedEpisode;
}

interface DownloadContextValue {
  openDownload: (request: DownloadRequest) => void;
  /** Status of the latest activity for exactly this request, if any. */
  getRequestStatus: (
    request: DownloadRequest,
  ) => DownloadActivityStatus | undefined;
  openSettings: () => void;
  /** The preferences were asked for and their code is on its way. */
  settingsPending: boolean;
  preferences: DownloadPreferences;
  deviceProfile: DeviceProfile;
  /** Where links go on this device (a phone sends Click'n'Load to
   *  MyJDownloader). */
  destination: DownloadDestination;
  /** The linked PC a download goes to, when the destination is a PC. */
  pcTarget: { id: string; name: string } | null;
  /** Linked PCs, once loaded (see loadPcs). */
  pcs: { id: string; name: string }[];
  /** Asks the API for the linked PCs (when this browser has linked one). */
  loadPcs: () => void;
  /** Sends the next downloads to `destination` (a PC: `pcId`). */
  chooseDestination: (destination: DownloadDestination, pcId?: string) => void;
  /** Fixed bottom stack where page-level bars (episode selection) portal in,
   *  so they never overlap the pending-download button. */
  dockSlot: HTMLElement | null;
  /** An episode's links for the current preferences, if already resolved. */
  cachedEpisodeLinks: (request: DownloadRequest) => EpisodeLinks | undefined;
  /** Resolves (once, then from cache) an episode's links. A failure or an
   *  episode without links is reported with a toast and gives null. */
  resolveEpisodeLinks: (
    request: DownloadRequest,
  ) => Promise<EpisodeLinks | null>;
  /** Copies resolved links (one provider's or all) with the usual toast. */
  copyEpisodeLinks: (
    request: DownloadRequest,
    links: EpisodeLinks,
    provider?: DownloadProviderId,
  ) => void;
}

const defaults: DownloadPreferences = {
  audio: "SUB",
  providers: ["MEGA", "PIXELDRAIN", "MP4UPLOAD"],
  destination: "CNL",
};
const storageKey = "animehub.download-preferences";
const DownloadContext = createContext<DownloadContextValue | null>(null);

type StorageName = "localStorage" | "sessionStorage";

/** Web storage where the browser allows it: downloads work without it. */
export function webStorage(name: StorageName): Storage | null {
  try {
    return window[name];
  } catch {
    return null;
  }
}

export function store(name: StorageName, key: string, value: string | null) {
  try {
    if (value === null) webStorage(name)?.removeItem(key);
    else webStorage(name)?.setItem(key, value);
  } catch {
    // Full or blocked: the live state still works.
  }
}

function storedPreferences(): DownloadPreferences | null {
  const raw = webStorage("localStorage")?.getItem(storageKey);
  if (!raw) return null;
  try {
    const stored = JSON.parse(raw) as Partial<DownloadPreferences>;
    return {
      audio: stored.audio === "DUB" ? "DUB" : defaults.audio,
      providers: stored.providers?.length
        ? stored.providers
        : defaults.providers,
      destination:
        stored.destination === "MYJD" ||
        stored.destination === "COPY" ||
        stored.destination === "DESKTOP"
          ? stored.destination
          : defaults.destination,
    };
  } catch {
    store("localStorage", storageKey, null);
    return null;
  }
}

const hasStoredJobs = () =>
  Boolean(webStorage("sessionStorage")?.getItem(activeDownloadJobsStorageKey));

/** State plus a ref to its latest value, for work that outlives a render
 *  (requests, polls, toasts). */
export function useStateRef<T>(initial: T) {
  const [value, setValue] = useState(initial);
  const ref = useRef(initial);
  const set = useCallback((next: T) => {
    ref.current = next;
    setValue(next);
  }, []);
  return [value, set, ref] as const;
}

export function useDownloads() {
  const value = useContext(DownloadContext);
  if (!value) throw new Error("DownloadProvider is missing.");
  return value;
}

/** A press that waits for the downloads' code. */
interface QueuedAction {
  run: (actions: DownloadRuntimeActions) => void;
  /** What shows it as pending: a request's buttons or the preferences'. */
  key?: string;
  /** Toast title if the code can't load. */
  failure: string;
  /** The code didn't load: ends the caller's wait and gives what
   *  «Reintentar» does instead. */
  giveUp?: () => QueuedAction;
}

const SETTINGS = "settings";

const openAction = (request: DownloadRequest): QueuedAction => ({
  run: (actions) => actions.openDownload(request),
  key: requestKey(request),
  failure: "No se pudo iniciar la descarga",
});

const idleState: DownloadRuntimeState = {
  getRequestStatus: () => undefined,
  pcTarget: null,
  pcs: [],
};

/**
 * What every page needs of the downloads: the preferences, the device and the
 * dock. The rest is DownloadRuntime, loaded on the first press or when a reload
 * left something running; until it is ready, presses wait in a queue and their
 * buttons show as pending.
 */
export function DownloadProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences, preferencesRef] = useStateRef(defaults);
  const [deviceProfile, setDeviceProfile, deviceProfileRef] =
    useStateRef<DeviceProfile>("unknown");
  const [dockSlot, setDockSlot] = useState<HTMLElement | null>(null);
  const [dockButtons, setDockButtons] = useState<HTMLElement | null>(null);
  const [Runtime, setRuntime] = useState<typeof DownloadRuntime | null>(null);
  const [runtimeState, setRuntimeState] = useState(idleState);
  const [queue, setQueue, queueRef] = useStateRef<QueuedAction[]>([]);
  const actionsRef = useRef<DownloadRuntimeActions | null>(null);
  const loadingRef = useRef(false);

  const savePreferences = useCallback(
    (next: DownloadPreferences) => {
      setPreferences(next);
      store("localStorage", storageKey, JSON.stringify(next));
    },
    [setPreferences],
  );

  /** Another tab may have changed the preferences since this one read them:
   *  an action goes where they say now. */
  const syncPreferences = useCallback(() => {
    const stored = storedPreferences();
    if (
      stored &&
      JSON.stringify(stored) !== JSON.stringify(preferencesRef.current)
    )
      setPreferences(stored);
  }, [preferencesRef, setPreferences]);

  const startRuntime = useCallback(
    function start() {
      // Set until it fails: once loaded, it stays.
      if (loadingRef.current) return;
      loadingRef.current = true;
      loadRuntime().then(
        (component) => setRuntime(() => component),
        () => {
          loadingRef.current = false;
          const failed = queueRef.current;
          setQueue([]);
          const again = failed.map((action) => action.giveUp?.() ?? action);
          const toastId = toast.danger(
            failed[0]?.failure ?? "No se pudieron reanudar las descargas",
            {
              description: "Comprueba tu conexión e inténtalo de nuevo.",
              timeout: 0,
              actionProps: {
                children: "Reintentar",
                onPress: () => {
                  toast.close(toastId);
                  setQueue([...queueRef.current, ...again]);
                  start();
                },
              },
            },
          );
        },
      );
    },
    [queueRef, setQueue],
  );

  const enqueue = useCallback(
    (action: QueuedAction) => {
      if (actionsRef.current) return action.run(actionsRef.current);
      setQueue([...queueRef.current, action]);
      startRuntime();
    },
    [queueRef, setQueue, startRuntime],
  );

  const onReady = useCallback(
    (actions: DownloadRuntimeActions) => {
      actionsRef.current = actions;
      const waiting = queueRef.current;
      setQueue([]);
      for (const action of waiting) action.run(actions);
    },
    [queueRef, setQueue],
  );

  const openDownload = useCallback(
    (request: DownloadRequest) => enqueue(openAction(request)),
    [enqueue],
  );

  const openSettings = useCallback(
    () =>
      enqueue({
        run: (actions) => actions.openSettings(),
        key: SETTINGS,
        failure: "No se pudieron abrir las preferencias",
      }),
    [enqueue],
  );

  const chooseDestination = useCallback(
    (destination: DownloadDestination, pcId?: string) => {
      syncPreferences();
      savePreferences({ ...preferencesRef.current, destination });
      // The PCs come from the runtime: with one chosen, it is there.
      if (pcId) actionsRef.current?.choosePc(pcId);
    },
    [preferencesRef, savePreferences, syncPreferences],
  );

  const loadPcs = useCallback(() => {
    if (hasRemoteSession())
      enqueue({
        run: (actions) => actions.loadPcs(),
        failure: "No se pudieron cargar los dispositivos vinculados",
      });
  }, [enqueue]);

  const cachedEpisodeLinks = useCallback(
    (request: DownloadRequest) =>
      actionsRef.current?.cachedEpisodeLinks(request),
    [],
  );

  const resolveEpisodeLinks = useCallback(
    (request: DownloadRequest) =>
      new Promise<EpisodeLinks | null>((resolve) =>
        enqueue({
          run: (actions) =>
            void actions.resolveEpisodeLinks(request).then(resolve),
          failure: "No se pudo iniciar la descarga",
          giveUp: () => {
            resolve(null);
            // As after a failed lookup: retrying copies every link.
            return openAction(request);
          },
        }),
      ),
    [enqueue],
  );

  const copyEpisodeLinks = useCallback(
    (...args: Parameters<DownloadContextValue["copyEpisodeLinks"]>) =>
      // The links come from the runtime: with them, it is there.
      actionsRef.current?.copyEpisodeLinks(...args),
    [],
  );

  const getRequestStatus = (request: DownloadRequest) => {
    const key = requestKey(request);
    return queue.some((action) => action.key === key)
      ? "resolving"
      : runtimeState.getRequestStatus(request);
  };

  const hydrateShell = useEffectEvent((profile: DeviceProfile) => {
    setDeviceProfile(profile);
    const stored = storedPreferences();
    if (stored) savePreferences(stored);
    // Jobs a reload interrupted and requests waiting for a PC show at once.
    if (hasStoredJobs() || hasRemoteSession()) startRuntime();
  });

  // Preferences changed in another tab apply here at once.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null)
        setPreferences(storedPreferences() ?? defaults);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [setPreferences]);

  useLayoutEffect(() => {
    const profile = getDeviceProfile();
    document.documentElement.dataset.device = profile;
    let active = true;
    queueMicrotask(() => {
      if (active) hydrateShell(profile);
    });
    return () => {
      active = false;
    };
  }, []);

  const effectiveDestination = getEffectiveDestination(
    deviceProfile,
    preferences.destination,
  );

  return (
    <DownloadContext.Provider
      value={{
        openDownload,
        getRequestStatus,
        openSettings,
        settingsPending: queue.some((action) => action.key === SETTINGS),
        preferences,
        deviceProfile,
        destination: effectiveDestination,
        pcTarget: runtimeState.pcTarget,
        pcs: runtimeState.pcs,
        loadPcs,
        chooseDestination,
        dockSlot,
        cachedEpisodeLinks,
        resolveEpisodeLinks,
        copyEpisodeLinks,
      }}
    >
      {children}
      <DownloadDock onButtons={setDockButtons} onSlot={setDockSlot} />
      {Runtime && (
        <Runtime
          preferences={preferences}
          preferencesRef={preferencesRef}
          deviceProfile={deviceProfile}
          deviceProfileRef={deviceProfileRef}
          savePreferences={savePreferences}
          syncPreferences={syncPreferences}
          dockButtons={dockButtons}
          onReady={onReady}
          onState={setRuntimeState}
        />
      )}
    </DownloadContext.Provider>
  );
}

/**
 * Bottom stack above the mobile nav: the pending-download button and any
 * page bar (episode selection) share one flex column, so they never overlap.
 * Its height is published as --download-dock-height for the toast region and
 * page padding.
 */
function DownloadDock({
  onButtons,
  onSlot,
}: {
  onButtons: (element: HTMLElement | null) => void;
  onSlot: (element: HTMLElement | null) => void;
}) {
  const dockRef = useRef<HTMLDivElement>(null);
  // A landmark only while it shows something (button or selection bar), so
  // its controls are reachable from landmark navigation.
  const [occupied, setOccupied] = useState(false);

  // Measured whenever its size changes, before paint (the page's end makes
  // room in the same frame).
  useLayoutEffect(() => {
    const dock = dockRef.current;
    if (!dock) return;
    const root = document.documentElement;
    const measure = () => {
      const height = dock.getBoundingClientRect().height;
      setOccupied(height > 0);
      root.style.setProperty(
        "--download-dock-height",
        height > 0 ? `${Math.ceil(height) + 12}px` : "0px",
      );
    };
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(dock);
    return () => {
      observer?.disconnect();
      root.style.removeProperty("--download-dock-height");
    };
  }, []);

  return (
    <div
      ref={dockRef}
      role={occupied ? "region" : undefined}
      aria-label={occupied ? "Descargas y selección" : undefined}
      className="download-dock page-container pointer-events-none flex flex-col items-end gap-3"
    >
      <div ref={onButtons} className="contents" />
      <div ref={onSlot} className="flex w-full justify-center empty:hidden" />
    </div>
  );
}
