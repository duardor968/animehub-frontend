"use client";

import { AlertDialog, Button } from "@heroui/react";
import { Download } from "lucide-react";

/** Confirmation dialog for large or multi-episode downloads, loaded on demand. */
export function DownloadConfirmDialog({
  isOpen,
  onOpenChange,
  heading,
  body,
  onConfirm,
}: {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  heading: string;
  body: string;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog.Backdrop
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      isDismissable
      isKeyboardDismissDisabled={false}
    >
      <AlertDialog.Container size="sm">
        <AlertDialog.Dialog>
          <AlertDialog.Header>
            <AlertDialog.Icon status="accent">
              <Download aria-hidden="true" />
            </AlertDialog.Icon>
            <AlertDialog.Heading>{heading}</AlertDialog.Heading>
          </AlertDialog.Header>
          <AlertDialog.Body>
            <p>{body}</p>
          </AlertDialog.Body>
          <AlertDialog.Footer>
            <Button slot="close" variant="tertiary">
              Cancelar
            </Button>
            <Button slot="close" onPress={onConfirm}>
              Descargar
            </Button>
          </AlertDialog.Footer>
        </AlertDialog.Dialog>
      </AlertDialog.Container>
    </AlertDialog.Backdrop>
  );
}
