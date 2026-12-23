"use client";

import { Spinner } from "@heroui/react";
import { useLinkStatus } from "next/link";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * Thin top progress indicator driven by Next 16's `useLinkStatus`. Must be
 * rendered inside a `<Link>`. Portaled to `document.body` so sticky headers
 * (`backdrop-filter`) or cards (`transform`) never trap `position: fixed`.
 */
export function LinkProgress() {
  const { pending } = useLinkStatus();
  if (!pending || typeof document === "undefined") return null;
  return createPortal(
    <div className="nav-progress-host" role="status" aria-live="polite">
      <progress className="nav-progress" aria-label="Cargando página" />
      <span className="sr-only">Cargando página…</span>
    </div>,
    document.body,
  );
}

/** Desktop navigation link label that dims subtly while its navigation is pending. */
export function NavLinkContent({ children }: { children: ReactNode }) {
  const { pending } = useLinkStatus();
  return (
    <>
      <span
        data-pending={pending || undefined}
        className="transition-opacity data-[pending=true]:opacity-65"
      >
        {children}
      </span>
      <LinkProgress />
    </>
  );
}

/** Mobile navigation slot: swaps its 20 px icon for HeroUI Spinner while pending. */
export function MobileNavPendingSlot({ icon }: { icon: ReactNode }) {
  const { pending } = useLinkStatus();
  return (
    <>
      {pending ? (
        <span className="grid size-5 place-items-center">
          <Spinner color="current" size="sm" aria-hidden="true" />
        </span>
      ) : (
        icon
      )}
      <LinkProgress />
    </>
  );
}
