import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LinkProgress,
  MobileNavPendingSlot,
  NavLinkContent,
} from "./link-progress";

const status = vi.hoisted(() => ({ pending: false }));

vi.mock("next/link", () => ({
  useLinkStatus: () => status,
}));

afterEach(() => {
  status.pending = false;
  cleanup();
});

describe("LinkProgress", () => {
  it("renders nothing when navigation is idle", () => {
    status.pending = false;
    render(<LinkProgress />);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("renders a top progressbar and polite status announcement while pending", () => {
    status.pending = true;
    render(<LinkProgress />);
    expect(
      screen.getByRole("progressbar", { name: "Cargando página" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Cargando página…");
  });

  it("marks desktop nav content as pending and swaps mobile icon for spinner", () => {
    status.pending = true;
    render(
      <div>
        <NavLinkContent>Catálogo</NavLinkContent>
        <MobileNavPendingSlot icon={<span data-testid="nav-icon" />} />
      </div>,
    );
    expect(screen.getByText("Catálogo")).toHaveAttribute(
      "data-pending",
      "true",
    );
    expect(screen.queryByTestId("nav-icon")).toBeNull();
  });
});
