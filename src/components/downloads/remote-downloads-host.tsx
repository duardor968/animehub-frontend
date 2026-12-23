"use client";

import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { toast } from "@heroui/react";
import { LazyOverlayBoundary, RetryableLazy } from "./lazy-overlay-boundary";
import { RemotePendingButton } from "./remote-pending-button";
import {
  useRemoteDownloads,
  type RemoteDownloads,
} from "./use-remote-downloads";

const loadRemoteDownloadDrawer = () =>
  import("./remote-panels").then((module) => module.RemoteDownloadDrawer);

export interface RemoteHostSnapshot {
  remote: RemoteDownloads;
  pendingButton: ReactNode;
}

/**
 * Isolated host for `useRemoteDownloads`, loaded lazily only when the browser
 * has a linked PC session, opens Preferences, or starts a DESKTOP download.
 */
export function RemoteDownloadsHost({
  settingsOpen,
  openPreferences,
  onSnapshot,
}: {
  settingsOpen: boolean;
  openPreferences: () => void;
  onSnapshot: (snapshot: RemoteHostSnapshot) => void;
}) {
  const remote = useRemoteDownloads(settingsOpen);
  const [drawerLoaded, setDrawerLoaded] = useState(false);
  const [drawerAttempt, setDrawerAttempt] = useState(0);

  if (remote.panel !== null && !drawerLoaded) setDrawerLoaded(true);

  const remotePending = remote.requests.find((r) => r.status === "pending");

  const targetId = remote.target?.id ?? null;
  const targetName = remote.target?.name ?? null;
  const pendingId = remotePending?.id ?? null;
  const pendingStatus = remotePending?.status ?? null;

  const emitSnapshot = useEffectEvent(() => {
    onSnapshot({
      remote,
      pendingButton: remotePending ? (
        <RemotePendingButton remote={remote} request={remotePending} />
      ) : null,
    });
  });

  useEffect(() => {
    emitSnapshot();
  }, [
    onSnapshot,
    remote.devices,
    remote.loaded,
    remote.requests,
    remote.preferred,
    targetId,
    targetName,
    remote.chosenDeviceId,
    remote.busy,
    remote.error,
    remote.errorScope,
    remote.profileRetry,
    remote.panel,
    remote.selectedRequest,
    remote.download,
    remote.canRetry,
    pendingId,
    pendingStatus,
  ]);

  if (!drawerLoaded) return null;

  return (
    <LazyOverlayBoundary
      resetKey={drawerAttempt}
      onError={(_error, retry) => {
        remote.setPanel(null);
        toast.danger("No se pudo abrir el panel de descargas", {
          description: "Comprueba tu conexión e inténtalo de nuevo.",
          actionProps: {
            children: "Reintentar",
            onPress: () => {
              setDrawerAttempt((n) => n + 1);
              retry();
              remote.list();
            },
          },
        });
      }}
    >
      <RetryableLazy
        load={loadRemoteDownloadDrawer}
        attempt={drawerAttempt}
        componentProps={{ remote, openPreferences }}
      />
    </LazyOverlayBoundary>
  );
}
