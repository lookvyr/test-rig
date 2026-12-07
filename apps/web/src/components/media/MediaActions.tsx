import type { MediaActionId } from "@t3tools/client-runtime/media-actions";
import {
  mediaReferenceFileName,
  type MediaReference,
} from "@t3tools/client-runtime/media-reference";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { AssetResource, ContextMenuItem, EnvironmentId } from "@t3tools/contracts";
import { DownloadIcon, Maximize2Icon } from "lucide-react";
import { useCallback, useRef, useState, type ReactElement } from "react";

import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { readLocalApi } from "../../localApi";
import { assetEnvironment } from "../../state/assets";
import { readPreparedConnection } from "../../state/session";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { downloadMedia, readMediaPng } from "./mediaContent";
import { Button } from "../ui/button";

export interface MediaActionSource {
  readonly kind: "image" | "video";
  readonly name: string;
  readonly src: string | null;
  readonly reference?: MediaReference;
  readonly asset?: { readonly environmentId: EnvironmentId; readonly resource: AssetResource };
  readonly onOpenFile?: () => void;
}

function mediaFileName(source: MediaActionSource): string {
  const resource = source.asset?.resource;
  return (
    (source.reference && mediaReferenceFileName(source.reference)) ||
    (resource && "fileName" in resource && resource.fileName) ||
    source.name ||
    source.kind
  );
}

/** Explicit byte operations get fresh capabilities without replacing a player's active source. */
function useMediaActions(source: MediaActionSource) {
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const actionUrl = useCallback(async () => {
    if (!source.asset) {
      if (!source.src) throw new Error("This media is unavailable. Try reopening the preview.");
      return source.src;
    }
    const { environmentId, resource } = source.asset;
    const connection = readPreparedConnection(environmentId);
    if (!connection) throw new Error("Reconnect to this environment and try again.");
    const result = await createAssetUrl({ environmentId, input: { resource } });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    const url = resolveAssetUrl(connection.httpBaseUrl, result.value.relativeUrl);
    if (!url) throw new Error("The environment returned an invalid media URL.");
    return url;
  }, [source, createAssetUrl]);
  const save = useCallback(async () => {
    await downloadMedia(await actionUrl(), mediaFileName(source));
  }, [actionUrl, source]);
  const copyImage = useCallback(async () => {
    const writeClipboard = window.desktopBridge?.writeClipboard;
    if (writeClipboard) {
      // The web clipboard needs a focused document, which a native context
      // menu on an inactive desktop window doesn't give us.
      const png = new Uint8Array(await (await readMediaPng(await actionUrl())).arrayBuffer());
      if (!(await writeClipboard({ png }))) {
        throw new Error("The image could not be copied. Try saving it instead.");
      }
      return;
    }
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
      throw new Error(
        "Image copying is unavailable. Use a secure browser connection or save the image.",
      );
    }
    // Start the clipboard write in the user gesture; fetching/decoding may finish later.
    await navigator.clipboard.write([
      new ClipboardItem({ "image/png": actionUrl().then(readMediaPng) }),
    ]);
  }, [actionUrl]);
  return { save, copyImage };
}

/** Discoverable actions for media embedded in a reply; context-menu actions remain available. */
export function MediaActionBar({
  source,
  onExpand,
}: {
  readonly source: MediaActionSource;
  readonly onExpand?: (() => void) | undefined;
}) {
  const { save } = useMediaActions(source);
  const [saving, setSaving] = useState(false);
  const noun = source.kind === "video" ? "video" : "image";
  const saveMedia = async () => {
    setSaving(true);
    try {
      await save();
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: `Could not save ${noun}`,
          description: error instanceof Error ? error.message : "The media download failed.",
        }),
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <span className="mt-1 flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
      <span className="min-w-0 flex-1 truncate" title={source.name}>
        {source.name}
      </span>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              size="icon-xs"
              variant="ghost-muted"
              aria-label={saving ? `Saving ${noun}` : `Save ${noun}`}
              disabled={saving || (source.src === null && !source.asset)}
              onClick={() => void saveMedia()}
            />
          }
        >
          <DownloadIcon aria-hidden />
        </TooltipTrigger>
        <TooltipPopup>{saving ? "Saving…" : `Save ${noun}`}</TooltipPopup>
      </Tooltip>
      {onExpand ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                aria-label={`Expand ${noun}`}
                onClick={onExpand}
              />
            }
          >
            <Maximize2Icon aria-hidden />
          </TooltipTrigger>
          <TooltipPopup>{`Expand ${noun}`}</TooltipPopup>
        </Tooltip>
      ) : null}
    </span>
  );
}

/** Adds source-aware actions and a tooltip to the existing media element without a layout wrapper. */
export function MediaActions({
  source,
  children,
}: {
  source: MediaActionSource;
  children: ReactElement;
}) {
  const { save, copyImage } = useMediaActions(source);
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const menuOpen = useRef(false);
  const reference = source.reference;
  const tooltip = reference?.kind === "file" ? reference.path : (reference?.url ?? source.name);

  const showMenu = async (position: { x: number; y: number }) => {
    const api = readLocalApi();
    if (!api || menuOpen.current) return;
    menuOpen.current = true;
    setTooltipOpen(false);
    let failureTitle = "Could not open media menu";
    let progressToast: ReturnType<typeof toastManager.add> | undefined;
    try {
      const noun = source.kind === "image" ? "image" : "video";
      const unavailable = source.src === null && source.asset === undefined;
      const canCopyImage =
        Boolean(window.desktopBridge?.writeClipboard) ||
        (typeof navigator !== "undefined" &&
          Boolean(navigator.clipboard?.write) &&
          typeof ClipboardItem !== "undefined");
      const items: ContextMenuItem<MediaActionId>[] = [];
      if (reference?.kind === "file") {
        items.push({ id: "copy-full-path", label: "Copy full path" });
        if (reference.relativePath)
          items.push({ id: "copy-relative-path", label: "Copy relative path" });
      } else if (reference?.kind === "url") {
        items.push({ id: "copy-url", label: "Copy URL" });
      }
      if (source.onOpenFile) items.push({ id: "open-file", label: "Open in file viewer" });
      items.push({ id: "save", label: `Save ${noun}`, disabled: unavailable });
      if (source.kind === "image") {
        items.push({
          id: "copy-image",
          label: "Copy image",
          disabled: unavailable || !canCopyImage,
        });
      }

      const action = await api.contextMenu.show(items, position);
      if (!action) return;
      failureTitle = `Could not ${items.find((item) => item.id === action)?.label.toLowerCase() ?? "complete media action"}`;
      const text =
        action === "copy-full-path" && reference?.kind === "file"
          ? reference.path
          : action === "copy-relative-path" && reference?.kind === "file"
            ? reference.relativePath
            : action === "copy-url" && reference?.kind === "url"
              ? reference.url
              : undefined;
      if (text !== undefined) {
        await writeTextToClipboard(text, reference?.kind === "file" ? "file path" : "URL");
        toastManager.add({
          type: "success",
          title: action === "copy-url" ? "URL copied" : "Path copied",
        });
      } else if (action === "open-file") {
        source.onOpenFile?.();
      } else if (action === "save" || action === "copy-image") {
        progressToast = toastManager.add({
          type: "loading",
          title: action === "save" ? `Preparing ${noun} download…` : "Copying image…",
        });
        await (action === "save" ? save() : copyImage());
        toastManager.update(progressToast, {
          type: "success",
          title: action === "save" ? "Download started" : "Image copied",
        });
      }
    } catch (error) {
      const toast = stackedThreadToast({
        type: "error",
        title: failureTitle,
        description: error instanceof Error ? error.message : "The media action failed.",
      });
      if (progressToast) toastManager.update(progressToast, toast);
      else toastManager.add(toast);
    } finally {
      menuOpen.current = false;
    }
  };

  return (
    <Tooltip open={tooltipOpen} onOpenChange={setTooltipOpen}>
      <TooltipTrigger
        render={children}
        tabIndex={0}
        onContextMenu={(event) => {
          if (event.defaultPrevented) return;
          event.preventDefault();
          event.stopPropagation();
          const bounds = event.currentTarget.getBoundingClientRect();
          void showMenu(
            event.clientX === 0 && event.clientY === 0
              ? { x: bounds.left, y: bounds.bottom }
              : { x: event.clientX, y: event.clientY },
          );
        }}
        onKeyDown={(event) => {
          if (
            event.defaultPrevented ||
            !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          const bounds = event.currentTarget.getBoundingClientRect();
          void showMenu({ x: bounds.left, y: bounds.bottom });
        }}
      />
      <TooltipPopup>{tooltip}</TooltipPopup>
    </Tooltip>
  );
}
