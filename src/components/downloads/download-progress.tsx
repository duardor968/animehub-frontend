"use client";

import { ProgressBar, ProgressCircle } from "@heroui/react";
import { formatNumber, plural } from "@/lib/format";

/** Progress bar inside a background-job toast, loaded on demand. */
export function DownloadToastProgress({
  current,
  total,
}: {
  current: number;
  total: number;
}) {
  return (
    <div className="flex items-center gap-3">
      <ProgressBar
        aria-label="Progreso de la descarga"
        size="sm"
        value={current}
        maxValue={total}
        valueLabel={`${formatNumber(current)} de ${plural(total, "episodio", "episodios")}`}
        className="flex-1"
      >
        <ProgressBar.Track>
          <ProgressBar.Fill />
        </ProgressBar.Track>
      </ProgressBar>
      <span aria-hidden="true" className="shrink-0 text-xs tabular-nums">
        {formatNumber(current)} de {formatNumber(total)}
      </span>
    </div>
  );
}

/** Progress circle in the dock for a dismissed running job, loaded on demand. */
export function DownloadDockProgress({
  current,
  total,
}: {
  current: number;
  total: number;
}) {
  return (
    <ProgressCircle
      aria-label="Progreso"
      value={current}
      maxValue={total}
      size="sm"
    >
      <ProgressCircle.Track>
        <ProgressCircle.TrackCircle />
        <ProgressCircle.FillCircle />
      </ProgressCircle.Track>
    </ProgressCircle>
  );
}
