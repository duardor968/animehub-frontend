import "@testing-library/jest-dom/vitest";
import { Toast, toast } from "@heroui/react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { apiFetch } from "@/lib/api/client";
import {
  copyLinks,
  isMyJdConnected,
  sendToClickNLoad,
  sendToMyJd,
} from "./download-client";
import { getDeviceProfile } from "./device-profile";
import { ClickNLoadError } from "./download-errors";
import {
  saveActiveDownloadJobs,
  type PersistedDownloadJob,
} from "./download-job-storage";
import { useEffect } from "react";
import {
  DownloadProvider,
  jobPollInterval,
  useDownloads,
  type EpisodeLinks,
} from "./download-provider";
import {
  activeDownloadJobsStorageKey,
  type DownloadRequest,
} from "./download-types";

vi.mock("@/lib/api/client", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/api/client")>();
  return { ...original, apiFetch: vi.fn() };
});

vi.mock("./download-client", () => ({
  connectMyJd: vi.fn(),
  copyLinks: vi.fn(async () => true),
  disconnectMyJd: vi.fn(async () => undefined),
  isMyJdConnected: vi.fn(() => false),
  listMyJdDevices: vi.fn(async () => []),
  sendToClickNLoad: vi.fn(async () => undefined),
  sendToMyJd: vi.fn(),
}));

// The downloads' code, which a test can hold back or make fail to load.
const code = vi.hoisted(() => ({ load: () => Promise.resolve() }));
vi.mock("./download-runtime", async (importOriginal) => {
  const original = await importOriginal<typeof import("./download-runtime")>();
  return {
    // import().then((module) => module.DownloadRuntime) waits for this.
    get DownloadRuntime() {
      return code.load().then(() => original.DownloadRuntime);
    },
  };
});

vi.mock("./device-profile", async (importOriginal) => {
  const original = await importOriginal<typeof import("./device-profile")>();
  return {
    ...original,
    getDeviceProfile: vi.fn(() => "desktop"),
  };
});

afterEach(() => {
  cleanup();
  toast.clear();
  vi.restoreAllMocks();
});

beforeAll(async () => {
  // The provider loads it on demand: here, before any test counts its time.
  await import("./download-runtime");
  // Reduced motion makes closed toasts leave the shared queue immediately,
  // so one test's toasts never leak into the next.
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  vi.clearAllMocks();
  vi.mocked(isMyJdConnected).mockReturnValue(false);
  vi.mocked(getDeviceProfile).mockReturnValue("desktop");
  vi.mocked(copyLinks).mockResolvedValue(true);
  vi.mocked(sendToClickNLoad).mockResolvedValue(undefined);
  vi.mocked(sendToMyJd).mockResolvedValue(undefined);
  code.load = () => Promise.resolve();
});

const range: DownloadRequest = {
  slug: "otome-game-sekai-2",
  title: "Otome Game Sekai 2",
  from: 1,
  to: 12,
};

function persist(overrides: Partial<PersistedDownloadJob> = {}) {
  const now = Date.now();
  saveActiveDownloadJobs(
    sessionStorage,
    [
      {
        id: "restored-activity",
        request: range,
        receipt: {
          jobId: "job-1",
          accessToken: "bearer-capability",
          expiresAt: new Date(now + 60 * 60_000).toISOString(),
        },
        destination: "CNL",
        createdAt: now - 1_000,
        current: 8,
        total: 12,
        deliveryAttempted: false,
        ...overrides,
      },
    ],
    now,
  );
}

function jobData(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      status: "COMPLETED",
      packageName: "Otome Game Sekai 2",
      completedItems: 12,
      failedItems: 0,
      totalItems: 12,
      episodes: [
        {
          episodeNumber: 12,
          audio: "SUB",
          links: [{ provider: "MEGA", url: "https://example.com/file" }],
          errorCode: null,
        },
      ],
      ...overrides,
    },
  };
}

const handle: { current: ReturnType<typeof useDownloads> | null } = {
  current: null,
};
function Controls() {
  const value = useDownloads();
  useEffect(() => {
    handle.current = value;
  });
  return null;
}
const controls = {
  openDownload: (request: DownloadRequest) =>
    handle.current?.openDownload(request),
  getRequestStatus: (request: DownloadRequest) =>
    handle.current?.getRequestStatus(request),
  downloads: () => handle.current as ReturnType<typeof useDownloads>,
};

function preferCopy(providers = ["MEGA", "PIXELDRAIN"]) {
  localStorage.setItem(
    "animehub.download-preferences",
    JSON.stringify({ audio: "SUB", providers, destination: "COPY" }),
  );
}

/** An episode's links, once the downloads' code (loaded on demand) has them. */
async function lookUp(request: DownloadRequest) {
  const found = vi.fn<(links: EpisodeLinks | null) => void>();
  act(() => {
    void controls.downloads().resolveEpisodeLinks(request).then(found);
  });
  await waitFor(() => expect(found).toHaveBeenCalled());
  return found.mock.calls[0][0];
}

function renderProvider() {
  return render(
    <>
      <Toast.Provider />
      <DownloadProvider>
        <div>AnimeHub</div>
        <Controls />
      </DownloadProvider>
    </>,
  );
}

/** The toast's "Anime · Ep. N" title (title and episodes are two spans). */
function summaryLine(text: string) {
  return screen.getAllByText(
    (_, element) =>
      element?.textContent?.replace(/\u00a0/g, " ") === text &&
      element.querySelector(":scope > .truncate") !== null,
  );
}

function toastWith(text: string | RegExp) {
  return screen
    .getAllByRole("alertdialog")
    .find((element) => within(element).queryByText(text));
}

describe("DownloadProvider restored jobs", () => {
  it("resumes polling but waits for an explicit delivery action", async () => {
    persist();
    vi.mocked(apiFetch).mockResolvedValue(jobData());

    renderProvider();

    expect(
      await screen.findByRole("button", { name: "Enviar a JDownloader" }),
    ).toBeVisible();
    expect(screen.getByText("1 enlace listo")).toBeVisible();
    expect(summaryLine("Otome Game Sekai 2 · Ep. 1–12")[0]).toBeVisible();
    expect(sendToClickNLoad).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(activeDownloadJobsStorageKey)).not.toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Enviar a JDownloader" }),
    );

    await waitFor(() =>
      expect(sendToClickNLoad).toHaveBeenCalledWith("Otome Game Sekai 2", [
        "https://example.com/file",
      ]),
    );
    expect(
      await screen.findByText("1 enlace enviado a JDownloader"),
    ).toBeVisible();
    await waitFor(() =>
      expect(sessionStorage.getItem(activeDownloadJobsStorageKey)).toBeNull(),
    );
  });

  it("survives a second reload until the user completes delivery", async () => {
    persist({ current: 12 });
    vi.mocked(apiFetch).mockResolvedValue(jobData());

    const firstMount = renderProvider();
    expect(
      await screen.findByRole("button", { name: "Enviar a JDownloader" }),
    ).toBeVisible();
    firstMount.unmount();

    renderProvider();

    expect(
      await screen.findByRole("button", { name: "Enviar a JDownloader" }),
    ).toBeVisible();
    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(sessionStorage.getItem(activeDownloadJobsStorageKey)).not.toBeNull();
  });

  it("warns when a reload interrupted an unconfirmed delivery", async () => {
    persist({ current: 12, deliveryAttempted: true });
    vi.mocked(apiFetch).mockResolvedValue(jobData());

    renderProvider();

    expect(await screen.findByText("Entrega sin confirmar")).toBeVisible();
    expect(screen.getByText(/para no duplicarlos/i)).toBeVisible();
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeVisible();
  });

  it("doesn't blame the reload for a delivery that had already failed", async () => {
    persist({ current: 12, deliveryAttempted: false, deliveryFailed: true });
    vi.mocked(apiFetch).mockResolvedValue(jobData());

    renderProvider();

    expect(await screen.findByText("1 enlace listo")).toBeVisible();
    expect(screen.getByText(/el último envío falló/i)).toBeVisible();
    expect(screen.queryByText("Entrega sin confirmar")).toBeNull();
  });

  it("updates one toast in place and keeps a dismissed job in the dock", async () => {
    persist({ current: 3 });
    let resolvePoll!: (value: unknown) => void;
    vi.mocked(apiFetch).mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePoll = resolve;
      }) as ReturnType<typeof apiFetch>,
    );

    renderProvider();

    const running = await screen.findByText("Reanudando la descarga");
    const toastElement = running.closest('[data-slot="toast"]');
    expect(toastElement).not.toBeNull();
    fireEvent.click(
      within(toastElement as HTMLElement).getByRole("button", {
        name: /close|cerrar/i,
      }),
    );

    const dock = await screen.findByRole("button", {
      name: "Mostrar descarga: Otome Game Sekai 2 · Ep. 1–12",
    });
    // Same words as the toast, counts formatted like every other count.
    expect(dock).toHaveTextContent("Reanudando la descarga · 3 de 12");

    vi.mocked(apiFetch).mockReturnValue(new Promise(() => undefined));
    await act(async () => {
      resolvePoll(
        jobData({ status: "RUNNING", completedItems: 4, episodes: [] }),
      );
    });

    expect(dock).toHaveTextContent("Buscando enlaces · 4 de 12");
    expect(screen.queryByText("Buscando enlaces")).toBeNull();
  });

  it("cancels the scheduled poll when the provider unmounts", async () => {
    persist({ current: 3 });
    vi.mocked(apiFetch).mockResolvedValue(
      jobData({ status: "RUNNING", completedItems: 4, episodes: [] }),
    );
    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    const clearTimeoutSpy = vi.spyOn(window, "clearTimeout");
    const view = renderProvider();

    await waitFor(() =>
      expect(
        setTimeoutSpy.mock.calls.some(([, delay]) => delay === 1_250),
      ).toBe(true),
    );
    const pollCallIndex = setTimeoutSpy.mock.calls.findIndex(
      ([, delay]) => delay === 1_250,
    );
    const pollTimeoutId = setTimeoutSpy.mock.results[pollCallIndex]?.value;

    view.unmount();

    expect(clearTimeoutSpy).toHaveBeenCalledWith(pollTimeoutId);
  });

  it("stays usable when the sessionStorage getter is blocked", () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      window,
      "sessionStorage",
    );
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      get() {
        throw new DOMException("Blocked", "SecurityError");
      },
    });
    try {
      const view = renderProvider();
      expect(screen.getByText("AnimeHub")).toBeVisible();
      view.unmount();
    } finally {
      if (descriptor)
        Object.defineProperty(window, "sessionStorage", descriptor);
    }
  });

  it("does not send twice when MyJDownloader is activated twice", async () => {
    sessionStorage.setItem("animehub.myjd.device", "device-1");
    persist({ current: 12, destination: "MYJD" });
    vi.mocked(isMyJdConnected).mockReturnValue(true);
    vi.mocked(apiFetch).mockResolvedValue(jobData());
    vi.mocked(sendToMyJd).mockImplementation(
      () => new Promise(() => undefined),
    );

    renderProvider();

    const deliverButton = await screen.findByRole("button", {
      name: "Enviar a MyJDownloader",
    });
    fireEvent.click(deliverButton);
    fireEvent.click(deliverButton);

    await waitFor(() => expect(sendToMyJd).toHaveBeenCalledTimes(1));
  });

  it("keeps a portable waiting-device job recoverable after closing the drawer", async () => {
    persist({ current: 12, destination: "MYJD" });
    vi.mocked(getDeviceProfile).mockReturnValue("portable");
    vi.mocked(apiFetch).mockResolvedValue(jobData());

    renderProvider();

    fireEvent.click(
      await screen.findByRole("button", { name: "Enviar a MyJDownloader" }),
    );
    const drawer = await screen.findByRole("dialog", {
      name: "Conectar MyJDownloader",
    });
    expect(
      within(drawer).getByText("Otome Game Sekai 2 · Ep. 1–12"),
    ).toBeVisible();
    fireEvent.click(within(drawer).getByRole("button", { name: "Cerrar" }));

    const recovery = await screen.findByRole("button", {
      name: "Mostrar descarga: Otome Game Sekai 2 · Ep. 1–12",
    });
    expect(recovery).toHaveTextContent("Elige un dispositivo");

    fireEvent.click(recovery);
    expect(
      await screen.findByRole("dialog", { name: "Conectar MyJDownloader" }),
    ).toBeVisible();
  });
});

describe("DownloadProvider requests", () => {
  const episodeOne: DownloadRequest = {
    slug: "tensei-goblin",
    title: "Tensei Goblin",
    episodeNumbers: [1],
  };
  const resolved = {
    data: {
      packageName: "Tensei Goblin",
      episodes: [
        {
          episodeNumber: 1,
          audio: "SUB",
          links: [
            { provider: "MEGA", url: "https://mega.example/1" },
            { provider: "PIXELDRAIN", url: "https://pixeldrain.example/1" },
          ],
          errorCode: null,
        },
      ],
    },
  };

  it("names the anime in the title and the links in the result", async () => {
    vi.mocked(apiFetch).mockResolvedValue(resolved);
    renderProvider();

    act(() => controls.openDownload(episodeOne));

    expect(
      await screen.findByText("2 enlaces enviados a JDownloader"),
    ).toBeVisible();
    expect(summaryLine("Tensei Goblin · Ep. 1")[0]).toBeVisible();
  });

  it("offers copy and MyJDownloader when Click'n'Load is unreachable", async () => {
    vi.mocked(apiFetch).mockResolvedValue(resolved);
    vi.mocked(sendToClickNLoad).mockRejectedValue(
      new ClickNLoadError("unreachable"),
    );
    renderProvider();

    act(() => controls.openDownload(episodeOne));

    expect(
      await screen.findByText("No se pudo conectar con JDownloader"),
    ).toBeVisible();
    expect(screen.getByText(/red local/)).toBeVisible();
    expect(screen.queryByText(/duplicar/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Usar MyJDownloader" }),
    ).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Copiar enlaces" }));

    await waitFor(() =>
      expect(copyLinks).toHaveBeenCalledWith([
        "https://mega.example/1",
        "https://pixeldrain.example/1",
      ]),
    );
    expect(await screen.findByText("2 enlaces copiados")).toBeVisible();
  });

  it("shows the links when the clipboard is blocked", async () => {
    localStorage.setItem(
      "animehub.download-preferences",
      JSON.stringify({
        audio: "SUB",
        providers: ["MEGA"],
        destination: "COPY",
      }),
    );
    vi.mocked(apiFetch).mockResolvedValue(resolved);
    vi.mocked(copyLinks).mockResolvedValue(false);
    renderProvider();
    await act(async () => undefined);

    act(() => controls.openDownload(episodeOne));

    expect(
      await screen.findByText("2 enlaces listos para copiar"),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Ver enlaces" }));
    const drawer = await screen.findByRole("dialog", {
      name: "Enlaces de descarga",
    });
    expect(within(drawer).getByRole("textbox")).toHaveValue(
      "https://mega.example/1\nhttps://pixeldrain.example/1",
    );
  });

  it("does not resend a request that is still running", async () => {
    vi.mocked(apiFetch).mockReturnValue(new Promise(() => undefined));
    renderProvider();

    act(() => controls.openDownload(episodeOne));
    act(() => controls.openDownload(episodeOne));

    await screen.findByText("Buscando enlaces");
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(summaryLine("Tensei Goblin · Ep. 1")).toHaveLength(1);
    expect(controls.getRequestStatus(episodeOne)).toBe("resolving");
  });

  it("maps API failures to Spanish copy", async () => {
    const { ApiResponseError } = await import("@/lib/api/client");
    vi.mocked(apiFetch).mockRejectedValue(
      new ApiResponseError(400, "No episodes match the requested scope."),
    );
    renderProvider();

    act(() => controls.openDownload(episodeOne));

    expect(await screen.findByText("Solicitud no válida")).toBeVisible();
    expect(
      screen.getByText("Ningún episodio coincide con los números indicados."),
    ).toBeVisible();
    expect(screen.queryByText(/No episodes match/)).toBeNull();
  });

  it("sends large selections as an explicit episode list", async () => {
    vi.mocked(apiFetch).mockImplementation(async (path) => {
      if (path.endsWith("/download-jobs"))
        return {
          data: {
            jobId: "job-e",
            accessToken: "token",
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
            missingEpisodeNumbers: [51],
          },
        };
      return new Promise(() => undefined);
    });
    renderProvider();
    const episodeNumbers = Array.from({ length: 51 }, (_, index) => index + 1);

    act(() =>
      controls.openDownload({
        slug: "one-piece",
        title: "One Piece",
        episodeNumbers,
      }),
    );
    const confirm = await screen.findByRole("alertdialog", {
      name: "¿Descargar 51 episodios?",
    });
    fireEvent.click(within(confirm).getByRole("button", { name: "Descargar" }));

    expect(
      await screen.findByText("Se omitió el episodio 51: no existe."),
    ).toBeVisible();
    const create = vi
      .mocked(apiFetch)
      .mock.calls.find(([path]) => path.endsWith("/download-jobs"));
    const body = JSON.parse(String(create?.[1]?.body));
    expect(body).toMatchObject({ scope: "EPISODES", episodeNumbers });
    expect(body).not.toHaveProperty("from");
  });

  it("refuses lists beyond what a job accepts", async () => {
    renderProvider();

    act(() =>
      controls.openDownload({
        slug: "one-piece",
        title: "One Piece",
        episodeNumbers: Array.from({ length: 5_001 }, (_, index) => index),
      }),
    );
    fireEvent.click(
      within(
        await screen.findByRole("alertdialog", { name: /5001/ }),
      ).getByRole("button", { name: "Descargar" }),
    );

    expect(await screen.findByText("Selección demasiado grande")).toBeVisible();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it("sends ranges with ordered bounds and can cancel the job", async () => {
    vi.mocked(apiFetch).mockImplementation(async (path, init) => {
      if (path.endsWith("/download-jobs"))
        return {
          data: {
            jobId: "job-9",
            accessToken: "token",
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          },
        };
      if (path.endsWith("/cancel")) return { data: { status: "CANCELLED" } };
      expect(init?.headers).toEqual({ authorization: "Bearer token" });
      return jobData({ status: "RUNNING", completedItems: 2, episodes: [] });
    });
    renderProvider();

    act(() =>
      controls.openDownload({ ...range, slug: "one-piece", from: 9, to: 4 }),
    );

    await screen.findByText("2 de 12");
    const create = vi
      .mocked(apiFetch)
      .mock.calls.find(([path]) => path.endsWith("/download-jobs"));
    expect(JSON.parse(String(create?.[1]?.body))).toMatchObject({
      scope: "RANGE",
      from: 4,
      to: 9,
    });

    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));

    expect(await screen.findByText("Descarga cancelada")).toBeVisible();
    expect(apiFetch).toHaveBeenCalledWith(
      "/download-jobs/job-9/cancel",
      expect.objectContaining({ method: "POST" }),
      true,
    );
  });

  it("retries only the failed episodes of a partial job", async () => {
    let retried = false;
    vi.mocked(apiFetch).mockImplementation(async (path) => {
      if (path.endsWith("/download-jobs"))
        return {
          data: {
            jobId: "job-p",
            accessToken: "token",
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          },
        };
      if (path.endsWith("/retry")) {
        retried = true;
        return { data: {} };
      }
      const episodes = [1, 2, 3].map((episodeNumber) => ({
        episodeNumber,
        audio: "SUB",
        links:
          episodeNumber === 2 && !retried
            ? []
            : [
                {
                  provider: "MEGA",
                  url: `https://mega.example/${episodeNumber}`,
                },
              ],
        errorCode:
          episodeNumber === 2 && !retried ? "NO_SUPPORTED_LINKS" : null,
      }));
      return jobData({
        status: retried ? "COMPLETED" : "PARTIAL",
        completedItems: retried ? 3 : 2,
        failedItems: retried ? 0 : 1,
        totalItems: 3,
        episodes,
      });
    });
    renderProvider();

    act(() =>
      controls.openDownload({ ...range, slug: "one-piece", from: 1, to: 3 }),
    );

    expect(await screen.findByText("Entrega parcial")).toBeVisible();
    expect(screen.getByText(/El episodio 2 no tiene enlaces/)).toBeVisible();
    expect(sendToClickNLoad).toHaveBeenLastCalledWith("Otome Game Sekai 2", [
      "https://mega.example/1",
      "https://mega.example/3",
    ]);

    fireEvent.click(
      screen.getByRole("button", { name: "Reintentar fallidos" }),
    );

    expect(
      await screen.findByText("1 enlace enviado a JDownloader"),
    ).toBeVisible();
    expect(sendToClickNLoad).toHaveBeenLastCalledWith("Otome Game Sekai 2", [
      "https://mega.example/2",
    ]);
    expect(toastWith("Entrega parcial")).toBeUndefined();
  });
});

describe("DownloadProvider job requests", () => {
  const receipt = (jobId = "job-k") => ({
    data: {
      jobId,
      accessToken: `token-${jobId}`,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      missingEpisodeNumbers: [],
    },
  });
  const keyOf = (call: unknown[]) =>
    ((call[1] as RequestInit | undefined)?.headers as Record<string, string>)?.[
      "idempotency-key"
    ];
  const jobPosts = () =>
    vi
      .mocked(apiFetch)
      .mock.calls.filter(([path]) => String(path).endsWith("/download-jobs"));

  it("sends an Idempotency-Key and reuses it when retrying an unknown outcome", async () => {
    const { ApiConnectionError } = await import("@/lib/api/client");
    vi.mocked(apiFetch).mockRejectedValueOnce(new ApiConnectionError());
    vi.mocked(apiFetch).mockImplementation(async (path) =>
      String(path).endsWith("/download-jobs")
        ? receipt()
        : new Promise(() => undefined),
    );
    renderProvider();

    act(() => controls.openDownload({ ...range, slug: "one-piece" }));
    expect(await screen.findByText("Sin conexión con AnimeHub")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));

    await waitFor(() => expect(jobPosts()).toHaveLength(2));
    const [first, second] = jobPosts().map(keyOf);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    // The API returns the job the first attempt may have created.
    expect(second).toBe(first);
  });

  it("starts over with a new key when the old one conflicts (422)", async () => {
    const { ApiResponseError } = await import("@/lib/api/client");
    vi.mocked(apiFetch)
      .mockRejectedValueOnce(new ApiResponseError(422, "Key reused"))
      .mockResolvedValueOnce(receipt())
      .mockReturnValue(new Promise(() => undefined));
    renderProvider();

    act(() => controls.openDownload({ ...range, slug: "one-piece" }));

    await waitFor(() => expect(jobPosts()).toHaveLength(2));
    const [first, second] = jobPosts().map(keyOf);
    expect(second).not.toBe(first);
    expect(await screen.findByText("Buscando enlaces")).toBeVisible();
  });

  it("cancels the job an abandoned request may have created", async () => {
    let posts = 0;
    vi.mocked(apiFetch).mockImplementation(async (path, init) => {
      if (String(path).endsWith("/download-jobs")) {
        posts += 1;
        // The first request never answers; the repeat returns the job.
        if (posts === 1)
          return new Promise((_, reject) =>
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            ),
          );
        return receipt("job-orphan");
      }
      return { data: { status: "CANCELLED" } };
    });
    renderProvider();

    act(() => controls.openDownload({ ...range, slug: "one-piece" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar" }));

    expect(await screen.findByText("Descarga cancelada")).toBeVisible();
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith(
        "/download-jobs/job-orphan/cancel",
        expect.objectContaining({
          method: "POST",
          headers: { authorization: "Bearer token-job-orphan" },
        }),
        true,
        expect.anything(),
      ),
    );
    const [first, second] = jobPosts().map(keyOf);
    expect(second).toBe(first);
  });

  it("keeps delivering when the job finished before the cancel arrived", async () => {
    let polls = 0;
    vi.mocked(apiFetch).mockImplementation(async (path) => {
      if (String(path).endsWith("/download-jobs")) return receipt("job-done");
      if (String(path).endsWith("/cancel"))
        return { data: { status: "COMPLETED" } };
      polls += 1;
      return polls === 1
        ? jobData({ status: "RUNNING", completedItems: 2, episodes: [] })
        : jobData();
    });
    renderProvider();

    act(() => controls.openDownload({ ...range, slug: "one-piece" }));
    await screen.findByText("2 de 12");
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));

    expect(
      await screen.findByText("1 enlace enviado a JDownloader"),
    ).toBeVisible();
    expect(sendToClickNLoad).toHaveBeenCalled();
    expect(screen.queryByText("Descarga cancelada")).toBeNull();
  });

  it("waits out a rate limit without reporting a lost connection", async () => {
    const { ApiResponseError } = await import("@/lib/api/client");
    let polls = 0;
    vi.mocked(apiFetch).mockImplementation(async (path) => {
      if (String(path).endsWith("/download-jobs")) return receipt("job-429");
      polls += 1;
      if (polls === 1)
        return jobData({ status: "RUNNING", completedItems: 2, episodes: [] });
      if (polls === 2)
        throw new ApiResponseError(429, "Too Many Requests", 7_000);
      return new Promise(() => undefined);
    });
    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    renderProvider();

    act(() => controls.openDownload({ ...range, slug: "one-piece" }));
    await screen.findByText("2 de 12");
    // The second poll runs after the regular 1.25 s and gets the 429.
    await waitFor(
      () =>
        expect(
          setTimeoutSpy.mock.calls.some(([, delay]) => delay === 7_000),
        ).toBe(true),
      { timeout: 3_000 },
    );
    expect(screen.getByText("Buscando enlaces")).toBeVisible();
    expect(screen.queryByText("Reconectando con AnimeHub")).toBeNull();
  });

  it("doesn't offer to retry a request the API rejected as invalid", async () => {
    const { ApiResponseError } = await import("@/lib/api/client");
    vi.mocked(apiFetch).mockRejectedValue(
      new ApiResponseError(400, "No episodes match the requested scope."),
    );
    renderProvider();

    act(() => controls.openDownload({ ...range, slug: "one-piece" }));

    expect(await screen.findByText("Solicitud no válida")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull();
  });

  it("polls big jobs less often", () => {
    expect(jobPollInterval(12)).toBe(1_250);
    expect(jobPollInterval(120)).toBe(2_000);
    expect(jobPollInterval(400)).toBe(3_000);
    expect(jobPollInterval(1_180)).toBe(5_000);
  });
});

describe("DownloadProvider drawer", () => {
  it("opens and closes the preferences without scrolling the page", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo");
    renderProvider();
    expect(screen.queryByRole("dialog")).toBeNull();

    act(() => handle.current?.openSettings());
    const drawer = await screen.findByRole("dialog", {
      name: "Preferencias de descarga",
    });
    expect(
      within(drawer).getByRole("radiogroup", { name: "Destino" }),
    ).toBeVisible();
    fireEvent.click(within(drawer).getByRole("button", { name: "Cerrar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    act(() => handle.current?.openSettings());
    expect(
      await screen.findByRole("dialog", { name: "Preferencias de descarga" }),
    ).toBeVisible();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("keeps at least one provider", async () => {
    renderProvider();
    act(() => handle.current?.openSettings());
    const drawer = await screen.findByRole("dialog", {
      name: "Preferencias de descarga",
    });
    for (const name of ["MEGA", "Pixeldrain"])
      fireEvent.click(within(drawer).getByRole("checkbox", { name }));

    // The last one marked can't be unmarked, and says why. Read-only, not
    // disabled: it stays focusable, so the reason is reachable.
    const last = within(drawer).getByRole("checkbox", { name: "MP4Upload" });
    fireEvent.click(last);
    expect(last).toBeChecked();
    expect(last).toBeEnabled();
    expect(last).toHaveAccessibleDescription("Al menos un proveedor");
    expect(
      JSON.parse(localStorage.getItem("animehub.download-preferences") ?? "{}")
        .providers,
    ).toEqual(["MP4UPLOAD"]);

    // transfer.it only copies: a JDownloader destination can't use it.
    const transfer = within(drawer).getByRole("checkbox", {
      name: "transfer.it",
    });
    fireEvent.click(transfer);
    expect(transfer).not.toBeChecked();
    expect(transfer).toHaveAccessibleDescription("Solo al copiar enlaces");
  });

  it("keeps the providers' priority when one is marked again", async () => {
    renderProvider();
    act(() => handle.current?.openSettings());
    const drawer = await screen.findByRole("dialog", {
      name: "Preferencias de descarga",
    });
    const mega = within(drawer).getByRole("checkbox", { name: "MEGA" });
    fireEvent.click(mega);
    fireEvent.click(mega);
    expect(
      JSON.parse(localStorage.getItem("animehub.download-preferences") ?? "{}")
        .providers,
    ).toEqual(["MEGA", "PIXELDRAIN", "MP4UPLOAD"]);
  });

  it("offers transfer.it when links are copied, beside the last JDownloader one", async () => {
    preferCopy(["MP4UPLOAD"]);
    renderProvider();
    act(() => handle.current?.openSettings());
    const drawer = await screen.findByRole("dialog", {
      name: "Preferencias de descarga",
    });
    const transfer = within(drawer).getByRole("checkbox", {
      name: "transfer.it",
    });
    fireEvent.click(transfer);
    expect(transfer).toBeChecked();
    expect(transfer).not.toHaveAccessibleDescription();
    expect(
      within(drawer).getByRole("checkbox", { name: "MP4Upload" }),
    ).toHaveAccessibleDescription("Al menos un proveedor");
  });
});

describe("DownloadProvider in several tabs", () => {
  const episode: DownloadRequest = {
    slug: "series",
    title: "Series",
    episodeNumbers: [1],
  };
  const otherTabChooses = (destination: string) => {
    const value = JSON.stringify({
      audio: "SUB",
      providers: ["MEGA"],
      destination,
    });
    localStorage.setItem("animehub.download-preferences", value);
    return value;
  };

  it("follows a destination chosen in another tab", async () => {
    renderProvider();
    await waitFor(() => expect(controls.downloads().destination).toBe("CNL"));
    const value = otherTabChooses("COPY");
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "animehub.download-preferences",
          newValue: value,
        }),
      );
    });
    expect(controls.downloads().destination).toBe("COPY");
  });

  it("sends where the stored preference says at the moment of the action", async () => {
    vi.mocked(apiFetch).mockResolvedValue({
      data: {
        packageName: "Series",
        episodes: [
          {
            episodeNumber: 1,
            audio: "SUB",
            links: [{ provider: "MEGA", url: "https://mega.example/1" }],
            errorCode: null,
          },
        ],
      },
    });
    renderProvider();
    await waitFor(() => expect(controls.downloads().destination).toBe("CNL"));
    // No event reached this tab (e.g. it was asleep): the action reads it.
    otherTabChooses("COPY");
    act(() => controls.openDownload(episode));
    await waitFor(() => expect(copyLinks).toHaveBeenCalled());
    expect(sendToClickNLoad).not.toHaveBeenCalled();
  });

  it("sends to the PC when another tab chose it after this one loaded", async () => {
    localStorage.setItem("animehub.remote.session.v1", "capability");
    vi.mocked(apiFetch).mockImplementation(async (path: string) =>
      path.startsWith("/remote/requests") ? { requests: [] } : { devices: [] },
    );
    renderProvider();
    await waitFor(() => expect(controls.downloads().destination).toBe("CNL"));
    otherTabChooses("DESKTOP");
    act(() => controls.openDownload(episode));
    await waitFor(() =>
      expect(apiFetch).toHaveBeenCalledWith(
        "/remote/devices",
        expect.anything(),
        true,
        expect.anything(),
      ),
    );
    expect(sendToClickNLoad).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalledWith(
      expect.stringContaining("/downloads/resolve"),
      expect.anything(),
      true,
    );
  });
});

describe("DownloadProvider large downloads", () => {
  const selection = (count: number): DownloadRequest => ({
    slug: "one-piece",
    title: "One Piece",
    episodeNumbers: Array.from({ length: count }, (_, index) => index + 1),
  });

  it("asks before 25 episodes or more, whatever started them", async () => {
    vi.mocked(apiFetch).mockReturnValue(new Promise(() => undefined));
    renderProvider();

    act(() => controls.openDownload({ ...range, from: 1, to: 25 }));
    const confirm = await screen.findByRole("alertdialog", {
      name: "¿Descargar los episodios 1–25?",
    });
    expect(confirm).toHaveTextContent(
      "Los enlaces de Otome Game Sekai 2 se enviarán a JDownloader, con todos los espejos de MEGA, Pixeldrain y MP4Upload.",
    );
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancelar" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("alertdialog", { name: /Descargar/ }),
      ).toBeNull(),
    );
    expect(apiFetch).not.toHaveBeenCalled();

    act(() => controls.openDownload(selection(24)));
    await screen.findByText("Buscando enlaces");
    expect(
      screen.queryByRole("alertdialog", { name: /¿Descargar/ }),
    ).toBeNull();
  });

  it("names the series when it downloads all of it", async () => {
    renderProvider();
    act(() =>
      controls.openDownload({
        ...range,
        from: undefined,
        to: undefined,
        all: true,
        total: 1180,
      }),
    );
    expect(
      await screen.findByRole("alertdialog", {
        name: "¿Descargar los 1180 episodios?",
      }),
    ).toBeVisible();
  });
});

describe("DownloadProvider dismissed work", () => {
  it("offers the copy instead of overwriting the clipboard after the toast was closed", async () => {
    preferCopy();
    persist({ current: 3, destination: "COPY" });
    let finishJob!: (value: unknown) => void;
    vi.mocked(apiFetch).mockReturnValueOnce(
      new Promise((resolve) => {
        finishJob = resolve;
      }) as ReturnType<typeof apiFetch>,
    );
    renderProvider();

    const running = await screen.findByText("Reanudando la descarga");
    fireEvent.click(
      within(running.closest('[data-slot="toast"]') as HTMLElement).getByRole(
        "button",
        { name: /close|cerrar/i },
      ),
    );
    await screen.findByRole("button", { name: /Mostrar descarga/ });
    await act(async () => finishJob(jobData()));

    expect(await screen.findByText("1 enlace listo")).toBeVisible();
    expect(copyLinks).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Copiar enlaces" }));
    await waitFor(() =>
      expect(copyLinks).toHaveBeenCalledWith(["https://example.com/file"]),
    );
    expect(await screen.findByText("1 enlace copiado")).toBeVisible();
  });
});

describe("DownloadProvider episode links", () => {
  const episodeFive: DownloadRequest = {
    slug: "one-piece",
    title: "One Piece",
    episodeNumbers: [5],
  };
  const resolvedFive = {
    data: {
      packageName: "One Piece",
      episodes: [
        {
          episodeNumber: 5,
          audio: "SUB",
          links: [
            { provider: "MEGA", url: "https://mega.example/5" },
            { provider: "PIXELDRAIN", url: "https://pixeldrain.example/5" },
          ],
          errorCode: null,
        },
      ],
    },
  };

  it("looks an episode up once and copies one provider or all", async () => {
    preferCopy();
    vi.mocked(apiFetch).mockResolvedValue(resolvedFive);
    renderProvider();
    await act(async () => undefined);

    const links = await lookUp(episodeFive);
    expect(links).not.toBeNull();
    expect(controls.downloads().cachedEpisodeLinks(episodeFive)).toEqual(links);
    await lookUp(episodeFive);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(String(vi.mocked(apiFetch).mock.calls[0][1]?.body)),
    ).toEqual({
      episodeNumbers: [5],
      audio: "SUB",
      providers: ["MEGA", "PIXELDRAIN"],
    });

    act(() =>
      controls.downloads().copyEpisodeLinks(episodeFive, links!, "PIXELDRAIN"),
    );
    expect(copyLinks).toHaveBeenLastCalledWith([
      "https://pixeldrain.example/5",
    ]);
    expect(
      await screen.findByText("1 enlace de Pixeldrain copiado"),
    ).toBeVisible();

    act(() => controls.downloads().copyEpisodeLinks(episodeFive, links!));
    expect(copyLinks).toHaveBeenLastCalledWith([
      "https://mega.example/5",
      "https://pixeldrain.example/5",
    ]);
    expect(await screen.findByText("2 enlaces copiados")).toBeVisible();
  });

  it("fails fast and visibly when an episode has no links", async () => {
    preferCopy();
    vi.mocked(apiFetch).mockResolvedValue({
      data: {
        packageName: "One Piece",
        episodes: [
          {
            episodeNumber: 5,
            audio: "SUB",
            links: [],
            errorCode: "NO_SUPPORTED_LINKS",
          },
        ],
      },
    });
    renderProvider();
    await act(async () => undefined);

    expect(await lookUp(episodeFive)).toBeNull();
    expect(await screen.findByText("No hay enlaces disponibles")).toBeVisible();
    expect(
      controls.downloads().cachedEpisodeLinks(episodeFive),
    ).toBeUndefined();
  });
});

describe("DownloadProvider code on demand", () => {
  const episode: DownloadRequest = {
    slug: "otome",
    title: "Otome",
    episodeNumbers: [3],
  };
  const resolved = {
    data: {
      packageName: "Otome",
      episodes: [
        {
          episodeNumber: 3,
          audio: "SUB",
          links: [{ provider: "MEGA", url: "https://example.com/3" }],
          errorCode: null,
        },
      ],
    },
  };
  const offline = () => Promise.reject(new Error("ChunkLoadError"));

  it("shows the pressed button as pending while the code loads", async () => {
    let arrive = () => {};
    const loaded = new Promise<void>((resolve) => (arrive = resolve));
    code.load = () => loaded;
    vi.mocked(apiFetch).mockReturnValue(new Promise(() => {}));
    renderProvider();
    act(() => controls.openDownload(episode));
    expect(controls.getRequestStatus(episode)).toBe("resolving");
    expect(
      controls.getRequestStatus({ ...episode, episodeNumbers: [4] }),
    ).toBeUndefined();
    expect(apiFetch).not.toHaveBeenCalled();

    await act(async () => arrive());
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));
    expect(controls.getRequestStatus(episode)).toBe("resolving");
  });

  it("downloads on «Reintentar» what was pressed when the code failed", async () => {
    code.load = offline;
    vi.mocked(apiFetch).mockResolvedValue(resolved);
    renderProvider();
    act(() => {
      controls.openDownload(episode);
      controls.openDownload({ ...episode, episodeNumbers: [4] });
    });
    expect(
      await screen.findByText("No se pudo iniciar la descarga"),
    ).toBeVisible();
    expect(controls.getRequestStatus(episode)).toBeUndefined();
    expect(apiFetch).not.toHaveBeenCalled();

    code.load = () => Promise.resolve();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    await waitFor(() => expect(sendToClickNLoad).toHaveBeenCalledTimes(2));
  });

  it("copies on «Reintentar» when the copy menu's lookup found no code", async () => {
    preferCopy();
    code.load = offline;
    vi.mocked(apiFetch).mockResolvedValue(resolved);
    renderProvider();
    expect(await lookUp(episode)).toBeNull();
    code.load = () => Promise.resolve();
    fireEvent.click(await screen.findByRole("button", { name: "Reintentar" }));
    await waitFor(() =>
      expect(copyLinks).toHaveBeenCalledWith(["https://example.com/3"]),
    );
  });

  it("opens the preferences on «Reintentar» when they could not load", async () => {
    code.load = offline;
    renderProvider();
    act(() => controls.downloads().openSettings());
    expect(controls.downloads().settingsPending).toBe(true);
    expect(
      await screen.findByText("No se pudieron abrir las preferencias"),
    ).toBeVisible();
    expect(controls.downloads().settingsPending).toBe(false);

    code.load = () => Promise.resolve();
    fireEvent.click(screen.getByRole("button", { name: "Reintentar" }));
    expect(
      await screen.findByRole("dialog", { name: "Preferencias de descarga" }),
    ).toBeVisible();
  });

  it("leaves the code out with only saved preferences, not with a job left", async () => {
    const load = vi.fn(() => Promise.resolve());
    code.load = load;
    preferCopy();
    const { unmount } = renderProvider();
    await act(async () => {});
    expect(controls.downloads().preferences.destination).toBe("COPY");
    expect(load).not.toHaveBeenCalled();
    unmount();

    vi.mocked(apiFetch).mockResolvedValue(jobData({ status: "RUNNING" }));
    persist();
    renderProvider();
    await waitFor(() => expect(load).toHaveBeenCalled());
  });
});
