"use client";

import { Button, Spinner, Tooltip } from "@heroui/react";
import { Settings } from "lucide-react";
import { preloadDownloadDrawer, useDownloads } from "./download-provider";

const label = "Preferencias de descarga";

/** Header button for the download preferences drawer: with its text from xl,
 *  icon-only below so the header search keeps its width. */
export function DownloadSettingsButton() {
  const { openSettings, settingsPending } = useDownloads();
  const actions = {
    // 40 px from md, as tall as the header search.
    size: "lg",
    variant: "secondary",
    "aria-label": label,
    isPending: settingsPending,
    onPress: openSettings,
    onHoverStart: preloadDownloadDrawer,
    onFocus: preloadDownloadDrawer,
  } as const;
  const icon = settingsPending ? (
    <Spinner color="current" size="sm" aria-hidden="true" />
  ) : (
    <Settings aria-hidden="true" />
  );
  return (
    <>
      <Button {...actions} className="max-xl:hidden">
        {icon}
        Preferencias
      </Button>
      <Tooltip delay={300}>
        <Button {...actions} isIconOnly className="xl:hidden">
          {icon}
        </Button>
        <Tooltip.Content>{label}</Tooltip.Content>
      </Tooltip>
    </>
  );
}
