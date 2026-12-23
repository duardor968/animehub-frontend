"use client";

import { useEffect } from "react";
import { RetryButton } from "@/components/retry-button";
import { StatusPage } from "@/components/status-page";
import "./globals.css";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error.digest ? `Error ${error.digest}` : error);
  }, [error]);

  return (
    <html lang="es" className="dark">
      <body>
        <title>Error al cargar · AnimeHub</title>
        <StatusPage
          title="No se pudo cargar esta página"
          action={<RetryButton onRetry={reset} />}
        />
      </body>
    </html>
  );
}
