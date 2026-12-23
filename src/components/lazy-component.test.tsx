import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LazyComponent } from "./lazy-component";

afterEach(cleanup);

const Menu = ({ label }: { label: string }) => <div role="menu">{label}</div>;

describe("LazyComponent", () => {
  it("shows its fallback until the code arrives", async () => {
    const load = async () => Menu;
    render(
      <LazyComponent
        load={load}
        props={{ label: "Destino" }}
        fallback={<button>Destino</button>}
      />,
    );
    expect(screen.getByRole("button", { name: "Destino" })).toBeVisible();
    expect(await screen.findByRole("menu")).toHaveTextContent("Destino");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps the fallback working when the code can't load", async () => {
    const load = () => Promise.reject(new Error("ChunkLoadError"));
    render(
      <LazyComponent
        load={load}
        props={{ label: "Destino" }}
        fallback={<button>Destino</button>}
      />,
    );
    await act(async () => {});
    expect(screen.getByRole("button", { name: "Destino" })).toBeVisible();
  });
});
