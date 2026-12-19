import type { SidebarRowLayout, SIDEBAR_ROW_ITEMS } from "@t3tools/contracts";
import { Fragment, type ReactNode } from "react";
import { cn } from "../lib/utils";

export const visibleCardLines = ["top", "middle", "bottom"] as const;

export function SidebarCardRows({
  layout,
  draft,
  controls,
  items,
}: {
  layout: SidebarRowLayout;
  draft: ReactNode;
  controls: ReactNode;
  items: Readonly<Record<(typeof SIDEBAR_ROW_ITEMS)[number], ReactNode>>;
}) {
  return (
    <>
      {visibleCardLines.map((line) => {
        const values = layout[line] ?? [];
        const slots = values.map((value, index) => {
          const key = value.split(":")[0] as keyof typeof items | "spacer";
          return { key, index, node: key === "spacer" ? <span className="flex-1" /> : items[key] };
        });
        const top = line === "top";
        if (
          !top &&
          !layout.keep?.includes(line) &&
          !slots.some(({ key, node }) => key !== "spacer" && node != null)
        )
          return null;
        return (
          <div
            key={line}
            data-sidebar-card-line={line}
            className={cn("flex min-h-5 min-w-0 items-center gap-1.5 text-xs", !top && "mt-0.5")}
          >
            {top && draft}
            {slots.map(({ index, node }) => (
              <Fragment key={index}>{node}</Fragment>
            ))}
            {top && controls}
          </div>
        );
      })}
    </>
  );
}
