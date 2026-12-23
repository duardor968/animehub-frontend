"use client";

import {
  Button,
  Dropdown,
  Label,
  Separator,
  Spinner,
  Tooltip,
  type Selection,
} from "@heroui/react";
import { ChevronDown, Copy, Download, X } from "lucide-react";
import { useRef, type RefObject } from "react";
import { formatNumber } from "@/lib/format";
import { MAX_JOB_EPISODES, useDownloads } from "../downloads/download-provider";
import { destinationOptions } from "../downloads/download-types";

const destinationLabel = (id: string) =>
  destinationOptions.find((option) => option.id === id)?.label ?? id;

function BusyIcon({ busy, copying }: { busy: boolean; copying: boolean }) {
  if (busy) return <Spinner size="sm" color="current" aria-hidden="true" />;
  return copying ? (
    <Copy aria-hidden="true" />
  ) : (
    <Download aria-hidden="true" />
  );
}

/** Where the selection goes, changed right there. The menu opens above the
 *  whole bar (`anchorRef`), so it never covers the count. */
function DestinationMenu({
  anchorRef,
}: {
  anchorRef: RefObject<HTMLDivElement | null>;
}) {
  const {
    destination,
    deviceProfile,
    pcTarget,
    pcs,
    loadPcs,
    chooseDestination,
    openSettings,
  } = useDownloads();
  const current =
    destination === "DESKTOP"
      ? pcTarget
        ? `PC · ${pcTarget.name}`
        : "AnimeHub para PC"
      : destinationLabel(destination);
  const selectedKey =
    destination === "DESKTOP"
      ? pcTarget
        ? `pc:${pcTarget.id}`
        : "DESKTOP"
      : destination;
  const options = [
    ...destinationOptions
      .filter(
        (option) => !(deviceProfile === "portable" && option.id === "CNL"),
      )
      .map((option) => ({ id: option.id, label: option.label })),
    ...(pcs.length
      ? pcs.map((pc) => ({ id: `pc:${pc.id}`, label: `PC · ${pc.name}` }))
      : destination === "DESKTOP"
        ? [{ id: "DESKTOP", label: current }]
        : []),
  ];
  const choose = (keys: Selection) => {
    const key = keys === "all" ? "" : String([...keys][0] ?? "");
    if (key.startsWith("pc:"))
      chooseDestination("DESKTOP", key.slice("pc:".length));
    else if (key && key !== "DESKTOP")
      chooseDestination(key as "CNL" | "MYJD" | "COPY");
  };
  return (
    <Dropdown onOpenChange={(open) => open && loadPcs()}>
      <Button
        size="sm"
        variant="tertiary"
        aria-label={`Destino: ${current}`}
        className="max-w-full"
      >
        <span className="min-w-0 truncate">{current}</span>
        <ChevronDown aria-hidden="true" />
      </Button>
      <Dropdown.Popover placement="top start" triggerRef={anchorRef}>
        <Dropdown.Menu
          aria-label="Destino"
          onAction={(key) => key === "settings" && openSettings()}
        >
          <Dropdown.Section
            aria-label="Destinos"
            selectionMode="single"
            selectedKeys={new Set([selectedKey])}
            onSelectionChange={choose}
          >
            {options.map((option) => (
              <Dropdown.Item
                key={option.id}
                id={option.id}
                textValue={option.label}
              >
                <Label>{option.label}</Label>
                <Dropdown.ItemIndicator />
              </Dropdown.Item>
            ))}
          </Dropdown.Section>
          <Separator />
          <Dropdown.Item
            id="settings"
            textValue="Preferencias de descarga"
            className="destination-menu__settings"
          >
            <Label>Preferencias de descarga</Label>
          </Dropdown.Item>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

/** Floating selection bar for EpisodeBrowser, loaded on demand once at least
 *  one episode is selected so Dropdown/Menu stay off initial page load. */
export function SelectionBar({
  count,
  copying,
  exiting,
  onExited,
  busy,
  onDownload,
  onClear,
}: {
  count: number;
  copying: boolean;
  /** The selection was emptied: the bar slides out, then `onExited`. */
  exiting: boolean;
  onExited: () => void;
  busy: boolean;
  onDownload: () => void;
  onClear: () => void;
}) {
  const tooLarge = count > MAX_JOB_EPISODES;
  const barRef = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={barRef}
      className="dock-bar pointer-events-auto flex w-full max-w-md items-center gap-2"
      data-exiting={exiting || undefined}
      inert={exiting}
      onAnimationEnd={(event) => {
        if (exiting && event.target === event.currentTarget) onExited();
      }}
    >
      <Tooltip delay={300}>
        <Button
          isIconOnly
          variant="ghost"
          aria-label="Deseleccionar"
          className="shrink-0"
          onPress={onClear}
        >
          <X aria-hidden="true" />
        </Button>
        <Tooltip.Content>Deseleccionar</Tooltip.Content>
      </Tooltip>
      <div className="mr-auto flex min-w-0 flex-col items-start">
        <span className="text-sm text-muted">
          {tooLarge ? (
            `Máximo ${formatNumber(MAX_JOB_EPISODES)} por descarga`
          ) : (
            <>
              <strong className="text-foreground">{formatNumber(count)}</strong>{" "}
              {count === 1 ? "seleccionado" : "seleccionados"}
            </>
          )}
        </span>
        <DestinationMenu anchorRef={barRef} />
      </div>
      <Button isDisabled={tooLarge} isPending={busy} onPress={onDownload}>
        <BusyIcon busy={busy} copying={copying} />
        {copying ? "Copiar" : "Descargar"}
      </Button>
    </div>
  );
}
