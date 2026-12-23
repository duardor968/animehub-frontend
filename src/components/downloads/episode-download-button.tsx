"use client";

import { Button, Spinner } from "@heroui/react";
import { Copy, Download } from "lucide-react";
import { formatEpisodeNumber } from "@/lib/format";
import { activeStatuses } from "./download-types";
import { useDownloads } from "./download-provider";
import { LazyOverlayBoundary, RetryableLazy } from "./lazy-overlay-boundary";

// The radial copy menu (and its react-aria hooks and provider marks) loads
// only when the viewer uses COPY with multiple providers.
const loadEpisodeCopyMenu = () =>
  import("./episode-copy-menu").then((module) => module.EpisodeCopyMenu);

/** An episode's own download button: a copy menu when links go to the
 *  clipboard from several servers, otherwise a download to the chosen
 *  destination (a plain copy with one server, which the menu would only
 *  repeat). The shared tooltip says the action; the accessible name adds the
 *  episode and, among several series (`withSeries`), the anime. */
export function EpisodeDownloadButton({
  slug,
  title,
  episodeNumber,
  lastNumber,
  withSeries = true,
  className = "",
}: {
  slug: string;
  title: string;
  episodeNumber: number;
  /** Several consecutive episodes, `episodeNumber` to this one. */
  lastNumber?: number;
  withSeries?: boolean;
  className?: string;
}) {
  const {
    deviceProfile,
    destination,
    preferences,
    getRequestStatus,
    openDownload,
    actionTooltip,
  } = useDownloads();
  const portable = deviceProfile === "portable";
  const copying = destination === "COPY";
  const several = lastNumber !== undefined && lastNumber !== episodeNumber;

  const [from, to] = several
    ? [Math.min(episodeNumber, lastNumber), Math.max(episodeNumber, lastNumber)]
    : [episodeNumber, episodeNumber];
  const request = {
    slug,
    title,
    episodeNumbers: Array.from({ length: to - from + 1 }, (_, i) => from + i),
  };
  const status = getRequestStatus(request);
  const pending = status !== undefined && activeStatuses.has(status);
  const episodes = several
    ? `${copying ? "de los" : "los"} episodios ${formatEpisodeNumber(from)}–${formatEpisodeNumber(to)}`
    : `${copying ? "del" : "el"} episodio ${formatEpisodeNumber(episodeNumber)}`;
  const label = `${copying ? "Copiar enlaces" : "Descargar"} ${episodes}${withSeries ? ` de ${title}` : ""}`;
  const hint = copying ? "Copiar enlaces" : "Descargar";

  const plainButton = (
    <Button
      isIconOnly
      aria-label={label}
      isPending={pending}
      className={`${className} episode-action`}
      onPress={() => {
        actionTooltip?.hide();
        openDownload(request);
      }}
      onHoverStart={(event) => {
        if (!portable && event.target instanceof HTMLElement)
          actionTooltip?.show(event.target, hint);
      }}
      onHoverEnd={() => actionTooltip?.hide()}
      onFocus={(event) => {
        if (
          !portable &&
          event.currentTarget instanceof HTMLElement &&
          event.currentTarget.matches(":focus-visible")
        )
          actionTooltip?.show(event.currentTarget, hint);
      }}
      onBlur={() => actionTooltip?.hide()}
    >
      {pending ? (
        <Spinner
          color="current"
          size="sm"
          aria-label={copying ? "Buscando enlaces" : "Preparando descarga"}
        />
      ) : copying ? (
        <Copy aria-hidden="true" />
      ) : (
        <Download aria-hidden="true" />
      )}
    </Button>
  );

  if (copying && preferences.providers.length > 1 && !several)
    return (
      <LazyOverlayBoundary fallback={plainButton}>
        <RetryableLazy
          load={loadEpisodeCopyMenu}
          attempt={0}
          fallback={plainButton}
          componentProps={{
            slug,
            title,
            episodeNumber,
            withSeries,
            className,
            portable,
          }}
        />
      </LazyOverlayBoundary>
    );

  return plainButton;
}
