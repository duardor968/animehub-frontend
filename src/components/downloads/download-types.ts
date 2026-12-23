export type AudioPreference = "SUB" | "DUB";
export type DownloadProviderId =
  | "MEGA"
  | "PIXELDRAIN"
  | "MP4UPLOAD"
  | "ONE_FICHIER"
  | "STREAMTAPE"
  | "TRANSFERIT";
/** Desktop receives episode metadata; the other destinations receive resolved links. */
export type DownloadDestination = "CNL" | "MYJD" | "COPY" | "DESKTOP";

/** Destination choices shown in preferences and the selection bar's menu. */
export const destinationOptions: Array<{
  id: DownloadDestination;
  label: string;
}> = [
  { id: "CNL", label: "Click'n'Load" },
  { id: "MYJD", label: "MyJDownloader" },
  { id: "COPY", label: "Copiar enlaces" },
];

/** Every provider, in the order the UI lists them. */
export const providerLabels: Record<DownloadProviderId, string> = {
  MEGA: "MEGA",
  PIXELDRAIN: "Pixeldrain",
  MP4UPLOAD: "MP4Upload",
  ONE_FICHIER: "1Fichier",
  STREAMTAPE: "Streamtape",
  TRANSFERIT: "transfer.it",
};

/** Offered only to copy: JDownloader has no plugin for transfer.it, so its
 *  links never go to a JDownloader. */
export const copyOnlyProviders: ReadonlySet<DownloadProviderId> = new Set([
  "TRANSFERIT",
]);

export interface DownloadPreferences {
  audio: AudioPreference;
  providers: DownloadProviderId[];
  destination: DownloadDestination;
}

export type DownloadActivityStatus =
  | "resolving"
  | "processing"
  | "ready"
  | "sending"
  | "handed-off"
  | "waiting-device"
  | "partial"
  | "error"
  | "cancelled";

export const activeStatuses: ReadonlySet<DownloadActivityStatus> = new Set([
  "resolving",
  "processing",
  "sending",
]);

export interface DownloadRequest {
  slug: string;
  title: string;
  episodeNumbers?: number[];
  all?: boolean;
  from?: number;
  to?: number;
  /** Known episode count for an `all` request, used only for copy. */
  total?: number;
  /** The anime's only video (a movie): its title alone names it. */
  movie?: boolean;
  /** Ask the API to re-scrape instead of reusing cached links (retries). */
  refresh?: boolean;
}
