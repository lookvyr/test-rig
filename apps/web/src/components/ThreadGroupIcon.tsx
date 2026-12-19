import {
  ProjectMonogramText,
  type ProjectIconColor,
  type ProjectIconOverride,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { FolderIcon } from "lucide-react";
import { createElement, useState } from "react";
import { lucideIconByName, lucideIconNames } from "../lib/lucideIconByName";
import { cn } from "../lib/utils";
import { PROJECT_ICON_COLORS, projectIconColorClassName } from "../projectIconColors";
import { Input } from "./ui/input";

export default function ThreadGroupIcon({ icon }: { icon: ProjectIconOverride }) {
  const container = "size-4 shrink-0 inline-grid place-items-center leading-none";
  if (icon.kind === "emoji")
    return (
      <span aria-hidden className={container}>
        {icon.emoji}
      </span>
    );
  const color = projectIconColorClassName(icon.color);
  if (icon.kind === "monogram")
    return (
      <span
        aria-hidden
        className={cn(container, color, "text-[10px] font-semibold tracking-tight")}
      >
        {icon.text}
      </span>
    );
  const Icon = lucideIconByName(icon.name) ?? FolderIcon;
  return createElement(Icon, { "aria-hidden": true, className: cn(container, color) });
}

const suggested = [
  "folder",
  "rocket",
  "code",
  "flask-conical",
  "git-branch",
  "bug",
  "layers",
  "star",
  "book-open",
  "package",
  "circle-check",
  "lightbulb",
];
const modes = ["Default", "Icon", "Emoji", "Initials"] as const;
type Mode = (typeof modes)[number];
interface Draft {
  mode: Mode;
  name: string;
  color: ProjectIconColor;
  text: string;
  emoji: string;
}

const isMonogram = Schema.is(ProjectMonogramText);
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function parseIcon({
  mode,
  name,
  color,
  text,
  emoji,
}: Draft): ProjectIconOverride | null | undefined {
  switch (mode) {
    case "Default":
      return undefined;
    case "Icon":
      return { kind: "lucide", name, color };
    case "Emoji": {
      const trimmed = emoji.trim();
      return Array.from(segmenter.segment(trimmed)).length === 1 &&
        /[\p{Extended_Pictographic}\p{Regional_Indicator}\u20E3]/u.test(trimmed)
        ? { kind: "emoji", emoji: trimmed }
        : null;
    }
    case "Initials": {
      const trimmed = text.trim();
      return isMonogram(trimmed) && Array.from(segmenter.segment(trimmed)).length <= 2
        ? { kind: "monogram", text: trimmed, color }
        : null;
    }
  }
}

export function ThreadGroupIconEditor({
  initial,
  onChange,
  disabled,
}: {
  initial: ProjectIconOverride | undefined;
  onChange: (icon: ProjectIconOverride | null | undefined) => void;
  disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState<Draft>(() => ({
    mode: !initial
      ? "Default"
      : initial.kind === "lucide"
        ? "Icon"
        : initial.kind === "emoji"
          ? "Emoji"
          : "Initials",
    name: initial?.kind === "lucide" ? initial.name : "folder",
    color: initial && initial.kind !== "emoji" ? initial.color : "blue",
    text: initial?.kind === "monogram" ? initial.text : "",
    emoji: initial?.kind === "emoji" ? initial.emoji : "",
  }));
  const update = (patch: Partial<Draft>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    onChange(parseIcon(next));
  };
  const current = parseIcon(draft);
  const search = query.trim().toLowerCase().replace(/\s+/gu, "-");
  const matches = search
    ? lucideIconNames
        .filter((name) => name.includes(search))
        .toSorted((a, b) => Number(b === search) - Number(a === search))
    : [...new Set([draft.name, ...suggested])];
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2">
      <legend className="sr-only">Group icon</legend>
      <div className="flex items-center gap-2">
        <span className="grid size-8 shrink-0 place-items-center rounded-md border bg-muted/50">
          {current ? (
            <ThreadGroupIcon icon={current} />
          ) : (
            <FolderIcon className="size-4 text-muted-foreground" aria-hidden />
          )}
        </span>
        <div className="grid flex-1 grid-cols-4 gap-0.5 rounded-md bg-muted p-0.5">
          {modes.map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={draft.mode === mode}
              className="rounded px-1 py-1 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs"
              onClick={() => update({ mode })}
            >
              {mode}
            </button>
          ))}
        </div>
      </div>
      {draft.mode === "Icon" ? (
        <>
          <Input
            aria-label="Find an icon"
            placeholder="Find an icon"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="grid max-h-28 grid-cols-8 gap-1 overflow-y-auto p-1">
            {matches.length === 0 ? (
              <span className="col-span-full text-xs text-muted-foreground">No matching icons</span>
            ) : (
              matches.slice(0, 96).map((name) => (
                <button
                  key={name}
                  aria-label={name}
                  title={name}
                  aria-pressed={draft.name === name}
                  type="button"
                  className="grid h-7 place-items-center rounded hover:bg-muted aria-pressed:ring-1 aria-pressed:ring-ring"
                  onClick={() => update({ name })}
                >
                  <ThreadGroupIcon icon={{ kind: "lucide", name, color: draft.color }} />
                </button>
              ))
            )}
          </div>
        </>
      ) : null}
      {draft.mode === "Emoji" ? (
        <Input
          aria-label="Group emoji"
          placeholder="One emoji"
          value={draft.emoji}
          maxLength={32}
          onChange={(e) => update({ emoji: e.target.value })}
        />
      ) : null}
      {draft.mode === "Initials" ? (
        <Input
          aria-label="Group initials"
          placeholder="One or two letters or numbers"
          value={draft.text}
          maxLength={32}
          onChange={(e) => update({ text: e.target.value })}
        />
      ) : null}
      {draft.mode === "Icon" || draft.mode === "Initials" ? (
        <div className="flex flex-wrap gap-1 px-0.5 py-1" role="group" aria-label="Icon color">
          {PROJECT_ICON_COLORS.map((color) => (
            <button
              type="button"
              key={color.value}
              title={color.label}
              aria-label={color.label}
              aria-pressed={draft.color === color.value}
              className={cn(
                "size-4 rounded-full ring-offset-2 ring-offset-background hover:ring-1 aria-pressed:ring-1 aria-pressed:ring-foreground",
                color.swatchClassName,
              )}
              onClick={() => update({ color: color.value })}
            />
          ))}
        </div>
      ) : null}
    </fieldset>
  );
}
