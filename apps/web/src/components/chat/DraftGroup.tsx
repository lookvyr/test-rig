import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadGroup } from "@t3tools/contracts";
import { FolderIcon } from "lucide-react";
import { environmentThreadShells } from "../../state/threads";
import { Button } from "../ui/button";

// Keep the group subscription local to drafts with an explicit destination.
// A paged-out group is still valid. Only the server knows its complete roster.
export function DraftGroup({
  environmentId,
  group,
  enabled,
  onRemove,
}: {
  environmentId: EnvironmentId;
  group: ThreadGroup;
  enabled: boolean;
  onRemove: () => void;
}) {
  const threads = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const current = threads.find(
    (thread) => thread.environmentId === environmentId && thread.group?.id === group.id,
  )?.group;
  const name = current?.name ?? group.name;
  return (
    <div className="mx-auto mb-2 flex w-full min-w-0 max-w-3xl items-center gap-2 rounded-lg border border-border/70 bg-muted/40 px-3 py-1.5 text-sm">
      <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate" title={name}>
        {enabled ? "New thread in " : "Thread groups disabled · "}
        <span className="font-medium">{name}</span>
      </span>
      <Button size="xs" variant="ghost" onClick={onRemove}>
        Remove group
      </Button>
    </div>
  );
}
