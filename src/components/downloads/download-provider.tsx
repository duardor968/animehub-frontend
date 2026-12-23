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
  DownloadRuntimeActions,
  DownloadRuntimeSnapshot,
} from "./download-runtime";
import type {
  DownloadActivityStatus,
  DownloadDestination,
  DownloadPreferences,
  DownloadProviderId,
  DownloadRequest,
} from "./download-types";
import { LazyOverlayBoundary, RetryableLazy } from "./lazy-overlay-boundary";
import { hasRemoteSession } from "./remote-session";

// The download engine, drawers, promo modal and remote-PC client load on
// demand on first use (or on mount only when a session/job already exists),
// keeping them out of every route's eager JS bundle.
const loadDownloadRuntimeComponent = () =>
  import("./download-runtime").then((module) => module.DownloadRuntime);

/** Starts fetching the runtime and drawer code ahead of a likely open (hover/focus). */
export function preloadDownloadDrawer() {
  void import("./download-runtime").catch(() => {});
  void import("./download-drawer").catch(() => {});
  void import("./download-client").catch(() => {});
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
  /** True while the preferences drawer chunk is loading on first click. */
  settingsPending?: boolean;
  /** Single shared tooltip for repeated episode action buttons. */
  actionTooltip?: {
    show: (anchor: HTMLElement, text: string) => void;
    hide: () => void;
  };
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
const activeJobsStorageKey = "animehub.download-jobs.v1";
const DownloadContext = createContext<DownloadContextValue | null>(null);

type StorageName = "localStorage" | "sessionStorage";

function webStorage(name: StorageName): Storage | null {
  try {
    return window[name];
  } catch {
    return null;
  }
}

function store(name: StorageName, key: string, value: string | null) {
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

function hasStoredJobs(): boolean {
  try {
    return Boolean(webStorage("sessionStorage")?.getItem(activeJobsStorageKey));
  } catch {
    return false;
  }
}

function useStateRef<T>(initial: T) {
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

type QueuedAction =
  | { type: "openDownload"; request: DownloadRequest }
  | { type: "openSettings" }
  | {
      type: "chooseDestination";
      destination: DownloadDestination;
      pcId?: string;
    }
  | { type: "loadPcs" }
  | {
      type: "resolveEpisodeLinks";
      request: DownloadRequest;
      resolve: (links: EpisodeLinks | null) => void;
    }
  | {
      type: "copyEpisodeLinks";
      request: DownloadRequest;
      links: EpisodeLinks;
      provider?: DownloadProviderId;
    };

const emptySnapshot: DownloadRuntimeSnapshot = {
  getRequestStatus: () => undefined,
  cachedEpisodeLinks: () => undefined,
  settingsPending: false,
  pcTarget: null,
  pcs: [],
  dockButtons: null,
};

/**
 * Thin eager shell for downloads: provides preferences, device profile, the
 * shared episode tooltip and the dock slot synchronously, and lazy-loads
 * `DownloadRuntime` (jobs, toasts, drawers, MyJD and remote-PC client) on
 * first user action or when an active session/job already exists.
 */
export function DownloadProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences, preferencesRef] = useStateRef(defaults);
  const [deviceProfile, setDeviceProfile, deviceProfileRef] =
    useStateRef<DeviceProfile>("unknown");
  const [dockSlot, setDockSlot] = useState<HTMLElement | null>(null);
  const [runtimeActive, setRuntimeActive] = useState(false);
  const [runtimeAttempt, setRuntimeAttempt] = useState(0);
  const [runtimeErrored, setRuntimeErrored] = useState(false);
  const [bootSettingsPending, setBootSettingsPending] = useState(false);
  const [snapshot, setSnapshot] =
    useState<DownloadRuntimeSnapshot>(emptySnapshot);

  const runtimeActionsRef = useRef<DownloadRuntimeActions | null>(null);
  const queuedActionsRef = useRef<QueuedAction[]>([]);

  const tooltipListeners = useRef(
    new Set<(next: { text: string; x: number; y: number } | null) => void>(),
  );
  const tooltipTimerRef = useRef<number | undefined>(undefined);
  const emitTooltip = useCallback(
    (next: { text: string; x: number; y: number } | null) => {
      tooltipListeners.current.forEach((listener) => listener(next));
    },
    [],
  );
  const clearActionTooltip = useCallback(() => {
    window.clearTimeout(tooltipTimerRef.current);
    tooltipTimerRef.current = undefined;
    emitTooltip(null);
  }, [emitTooltip]);
  const showActionTooltip = useCallback(
    (anchor: HTMLElement, text: string) => {
      window.clearTimeout(tooltipTimerRef.current);
      tooltipTimerRef.current = window.setTimeout(() => {
        if (!anchor.isConnected) return;
        const rect = anchor.getBoundingClientRect();
        emitTooltip({
          text,
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top - 8),
        });
      }, 300);
    },
    [emitTooltip],
  );

  const savePreferences = useCallback(
    (next: DownloadPreferences) => {
      setPreferences(next);
      store("localStorage", storageKey, JSON.stringify(next));
    },
    [setPreferences],
  );

  const syncPreferences = useCallback(() => {
    const stored = storedPreferences();
    if (
      stored &&
      JSON.stringify(stored) !== JSON.stringify(preferencesRef.current)
    )
      setPreferences(stored);
  }, [preferencesRef, setPreferences]);

  const activateRuntime = useCallback(() => {
    if (runtimeErrored) {
      setRuntimeErrored(false);
      setRuntimeAttempt((n) => n + 1);
    }
    setRuntimeActive(true);
  }, [runtimeErrored]);

  const flushQueue = useCallback((actions: DownloadRuntimeActions) => {
    const queued = queuedActionsRef.current.splice(0);
    for (const item of queued) {
      switch (item.type) {
        case "openDownload":
          actions.openDownload(item.request);
          break;
        case "openSettings":
          actions.openSettings();
          break;
        case "chooseDestination":
          actions.chooseDestination(item.destination, item.pcId);
          break;
        case "loadPcs":
          actions.loadPcs();
          break;
        case "resolveEpisodeLinks":
          void actions.resolveEpisodeLinks(item.request).then(item.resolve);
          break;
        case "copyEpisodeLinks":
          actions.copyEpisodeLinks(item.request, item.links, item.provider);
          break;
      }
    }
  }, []);

  const handleRegister = useCallback(
    (actions: DownloadRuntimeActions) => {
      runtimeActionsRef.current = actions;
      setBootSettingsPending(false);
      setRuntimeErrored(false);
      flushQueue(actions);
    },
    [flushQueue],
  );

  const openDownload = useCallback(
    (request: DownloadRequest) => {
      if (runtimeActionsRef.current) {
        runtimeActionsRef.current.openDownload(request);
        return;
      }
      queuedActionsRef.current.push({ type: "openDownload", request });
      activateRuntime();
    },
    [activateRuntime],
  );

  const openSettings = useCallback(() => {
    if (runtimeActionsRef.current) {
      runtimeActionsRef.current.openSettings();
      return;
    }
    setBootSettingsPending(true);
    queuedActionsRef.current.push({ type: "openSettings" });
    activateRuntime();
  }, [activateRuntime]);

  const chooseDestination = useCallback(
    (destination: DownloadDestination, pcId?: string) => {
      if (runtimeActionsRef.current) {
        runtimeActionsRef.current.chooseDestination(destination, pcId);
        return;
      }
      syncPreferences();
      savePreferences({ ...preferencesRef.current, destination });
      if (pcId) {
        queuedActionsRef.current.push({
          type: "chooseDestination",
          destination,
          pcId,
        });
        activateRuntime();
      }
    },
    [activateRuntime, preferencesRef, savePreferences, syncPreferences],
  );

  const loadPcs = useCallback(() => {
    if (!hasRemoteSession()) return;
    if (runtimeActionsRef.current) {
      runtimeActionsRef.current.loadPcs();
      return;
    }
    queuedActionsRef.current.push({ type: "loadPcs" });
    activateRuntime();
  }, [activateRuntime]);

  const resolveEpisodeLinks = useCallback(
    (request: DownloadRequest): Promise<EpisodeLinks | null> => {
      if (runtimeActionsRef.current)
        return runtimeActionsRef.current.resolveEpisodeLinks(request);
      return new Promise<EpisodeLinks | null>((resolve) => {
        queuedActionsRef.current.push({
          type: "resolveEpisodeLinks",
          request,
          resolve,
        });
        activateRuntime();
      });
    },
    [activateRuntime],
  );

  const copyEpisodeLinks = useCallback(
    (
      request: DownloadRequest,
      links: EpisodeLinks,
      provider?: DownloadProviderId,
    ) => {
      if (runtimeActionsRef.current) {
        runtimeActionsRef.current.copyEpisodeLinks(request, links, provider);
        return;
      }
      queuedActionsRef.current.push({
        type: "copyEpisodeLinks",
        request,
        links,
        provider,
      });
      activateRuntime();
    },
    [activateRuntime],
  );

  const hydrateShell = useEffectEvent((profile: DeviceProfile) => {
    setDeviceProfile(profile);
    const stored = storedPreferences();
    if (stored) savePreferences(stored);
    if (stored || hasStoredJobs() || hasRemoteSession()) setRuntimeActive(true);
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

  useEffect(() => () => window.clearTimeout(tooltipTimerRef.current), []);

  const effectiveDestination = getEffectiveDestination(
    deviceProfile,
    preferences.destination,
  );
  const settingsPending = bootSettingsPending || snapshot.settingsPending;

  return (
    <DownloadContext.Provider
      value={{
        openDownload,
        getRequestStatus: snapshot.getRequestStatus,
        openSettings,
        settingsPending,
        actionTooltip: {
          show: showActionTooltip,
          hide: clearActionTooltip,
        },
        preferences,
        deviceProfile,
        destination: effectiveDestination,
        pcTarget: snapshot.pcTarget,
        pcs: snapshot.pcs,
        loadPcs,
        chooseDestination,
        dockSlot,
        cachedEpisodeLinks: snapshot.cachedEpisodeLinks,
        resolveEpisodeLinks,
        copyEpisodeLinks,
      }}
    >
      {children}
      <ActionTooltipHost
        listeners={tooltipListeners}
        onDismiss={clearActionTooltip}
      />
      <DownloadDock onSlot={setDockSlot} buttons={snapshot.dockButtons} />
      {runtimeActive && (
        <LazyOverlayBoundary
          resetKey={runtimeAttempt}
          onError={(_error, retry) => {
            const dropped = queuedActionsRef.current.splice(0);
            const reopenSettings = dropped.some(
              (item) => item.type === "openSettings",
            );
            for (const item of dropped) {
              if (item.type === "resolveEpisodeLinks") item.resolve(null);
            }
            setBootSettingsPending(false);
            setRuntimeErrored(true);
            toast.danger("No se pudo abrir la ventana", {
              description: "Comprueba tu conexión e inténtalo de nuevo.",
              actionProps: {
                children: "Reintentar",
                onPress: () => {
                  setRuntimeErrored(false);
                  if (reopenSettings) {
                    setBootSettingsPending(true);
                    queuedActionsRef.current.push({ type: "openSettings" });
                  }
                  setRuntimeAttempt((n) => n + 1);
                  retry();
                },
              },
            });
          }}
        >
          <RetryableLazy
            load={loadDownloadRuntimeComponent}
            attempt={runtimeAttempt}
            componentProps={{
              preferences,
              preferencesRef,
              deviceProfile,
              deviceProfileRef,
              savePreferences,
              syncPreferences,
              onRegister: handleRegister,
              onSnapshot: setSnapshot,
            }}
          />
        </LazyOverlayBoundary>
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
  onSlot,
  buttons,
}: {
  onSlot: (element: HTMLElement | null) => void;
  buttons: ReactNode;
}) {
  const dockRef = useRef<HTMLDivElement>(null);
  const [occupied, setOccupied] = useState(false);
  const showsButton = Boolean(buttons);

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
  }, [showsButton]);

  return (
    <div
      ref={dockRef}
      role={occupied ? "region" : undefined}
      aria-label={occupied ? "Descargas y selección" : undefined}
      className="download-dock page-container pointer-events-none flex flex-col items-end gap-3"
    >
      {buttons}
      <div ref={onSlot} className="flex w-full justify-center empty:hidden" />
    </div>
  );
}

function ActionTooltipHost({
  listeners,
  onDismiss,
}: {
  listeners: {
    current: Set<(next: { text: string; x: number; y: number } | null) => void>;
  };
  onDismiss: () => void;
}) {
  const [state, setState] = useState<{
    text: string;
    x: number;
    y: number;
  } | null>(null);
  useEffect(() => {
    const set = listeners.current;
    set.add(setState);
    return () => {
      set.delete(setState);
    };
  }, [listeners]);
  useEffect(() => {
    if (!state) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onDismiss();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onDismiss, {
      passive: true,
      capture: true,
    });
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onDismiss, { capture: true });
    };
  }, [state, onDismiss]);
  if (!state) return null;
  return (
    <div
      role="tooltip"
      className="tooltip fixed z-60 pointer-events-none -translate-x-1/2 -translate-y-full"
      style={{ left: state.x, top: state.y }}
    >
      {state.text}
    </div>
  );
}
