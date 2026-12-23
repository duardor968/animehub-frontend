"use client";

import { Button } from "@heroui/react";
import type { RemoteRequest } from "./remote-client";
import type { RemoteDownloads } from "./use-remote-downloads";

/** The dock's way back to a request still waiting for its PC. Its state is
 *  never what gets cut: a long PC name gives way first. */
export function RemotePendingButton({
  remote,
  request,
}: {
  remote: RemoteDownloads;
  request: RemoteRequest;
}) {
  const { state, name } = remote.brief(request);
  return (
    <Button
      variant="secondary"
      className="pointer-events-auto max-w-full"
      aria-label={remote.status(request)}
      onPress={() => remote.view(request.id)}
    >
      {/* One run of text: the button's gap would widen the space after "·". */}
      <span className="flex min-w-0">
        <span className="shrink-0 whitespace-pre">{state} · </span>
        <span className="min-w-0 truncate">{name}</span>
      </span>
    </Button>
  );
}
