"use client";

import { Typography } from "@heroui/react";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { EmptyState } from "@/components/empty-state";
import { RetryButton } from "@/components/retry-button";
import { SectionBoundary } from "@/components/section-boundary";

/** The episodes failed to load: the rest of the anime's page stays. */
export function EpisodesBoundary({ children }: { children: ReactNode }) {
  const router = useRouter();
  return (
    <SectionBoundary
      fallback={(reset) => (
        <section id="episodios" aria-labelledby="episodios-titulo">
          <Typography type="h2" id="episodios-titulo" className="mb-4">
            Episodios
          </Typography>
          <EmptyState
            title="No se pudieron cargar los episodios"
            action={
              <RetryButton
                variant="secondary"
                onRetry={() => {
                  router.refresh();
                  reset();
                }}
              />
            }
          />
        </section>
      )}
    >
      {children}
    </SectionBoundary>
  );
}
