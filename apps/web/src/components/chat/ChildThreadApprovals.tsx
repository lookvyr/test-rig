import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import type { ChildThreadApproval } from "@t3tools/client-runtime/state/thread-requests";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useState, type ReactNode } from "react";
import { useEnvironmentScope } from "../../state/session";
import {
  childThreadApprovalsAtom,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";

export function ChildApproval({ entry }: { entry: ChildThreadApproval }) {
  return (
    <section
      aria-label={`Approval from ${entry.title}`}
      className="rounded-lg border border-border bg-background p-3 text-xs"
    >
      <p className="mb-2 font-medium">Approval needed from {entry.title}</p>
      <ChildApprovalBody entry={entry} />
    </section>
  );
}

export function ChildApprovalBody({
  entry,
  staleNote,
}: {
  entry: Pick<ChildThreadApproval, "thread" | "approval">;
  staleNote?: ReactNode;
}) {
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { approval } = entry;
  return (
    <>
      <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono">
        {approval.detail || approval.requestKind}
      </pre>
      {approval.appName ? <p className="mt-2 text-muted-foreground">{approval.appName}</p> : null}
      {approval.responseCapability !== "live" ? (
        <p className="mt-2 text-warning">
          {staleNote ??
            "Provider process is gone. Interrupt or restart the child thread to respond."}
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        <ComposerPendingApprovalActions
          requestId={approval.requestId}
          isResponding={responding}
          canRespond={canRespond && approval.responseCapability === "live"}
          options={approval.options}
          onRespondToApproval={async (requestId, decision) => {
            if (!canRespond || responding) return;
            setResponding(true);
            setError(null);
            const result = await respond({
              environmentId: entry.thread.environmentId,
              input: { threadId: entry.thread.threadId, requestId, decision },
            });
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const failure = squashAtomCommandFailure(result);
              setError(
                failure instanceof Error ? failure.message : "Failed to submit approval decision.",
              );
            }
            setResponding(false);
            return result;
          }}
        />
      </div>
      {error !== null ? (
        <p role="alert" className="mt-2 text-destructive">
          {error}
        </p>
      ) : null}
    </>
  );
}

export function ChildThreadApprovals({
  threadRef,
  onOpenThread,
}: {
  threadRef: ScopedThreadRef | null;
  onOpenThread: (threadId: ThreadId) => void;
}) {
  const approvals = useAtomValue(childThreadApprovalsAtom(threadRef));
  const children = useAtomValue(environmentThreadShells.childThreadInputsAtom(threadRef));
  // Questions, sign-ins and secrets stay in the asking thread. A jump needs
  // only its shell, so no other worker's transcript or draft is subscribed here.
  const inputs = children.filter(
    (child) => child.hasPendingUserInput && !child.hasPendingApprovals,
  );
  if (approvals.length === 0 && inputs.length === 0) return null;
  return (
    <div className="mb-2 flex max-h-80 flex-col gap-2 overflow-auto">
      {approvals.map((entry) => (
        <ChildApproval
          key={JSON.stringify([
            entry.thread.environmentId,
            entry.thread.threadId,
            entry.approval.requestId,
          ])}
          entry={entry}
        />
      ))}
      {inputs.map((child) => (
        <button
          key={child.id}
          type="button"
          className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background p-3 text-left text-xs hover:bg-accent"
          onClick={() => onOpenThread(child.id)}
        >
          <span className="truncate">Input needed in {child.title}</span>
          <span className="shrink-0 font-medium">Open thread</span>
        </button>
      ))}
    </div>
  );
}
