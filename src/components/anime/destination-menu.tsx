"use client";

import {
  Button,
  Dropdown,
  Label,
  Separator,
  type Selection,
} from "@heroui/react";
import { ChevronDown } from "lucide-react";
import type { RefObject } from "react";
import { useDownloads } from "../downloads/download-provider";
import { destinationOptions } from "../downloads/download-types";

/** Where the selection goes, changed right there. The menu opens above the
 *  whole bar (`anchorRef`), so it never covers the count. */
export function DestinationMenu({
  current,
  anchorRef,
}: {
  /** The destination's name, on the button. */
  current: string;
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
