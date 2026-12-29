import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { ComposerHandleContext } from "../../composerHandleContext";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { threadFamilies, useThreadFamily } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import ChatView from "../ChatView";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { useWorkflowThreadOpen } from "./useWorkflowThreadOpen";

export default function WorkflowThreadPane({
  viaEnvironmentId,
  threadRef,
}: {
  readonly viaEnvironmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
}) {
  const { open } = useWorkflowThreadOpen(viaEnvironmentId, threadRef.environmentId);
  if (open === "unavailable")
    return (
      <p role="status" className="p-3 text-xs text-muted-foreground">
        This thread’s environment is unavailable.
      </p>
    );
  return <ConnectedWorkflowThreadPane threadRef={threadRef} />;
}

function ConnectedWorkflowThreadPane({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const shell = useQuietThreadShell(threadRef);
  // Workflow threads are omitted from the sidebar snapshot. Keep their own family mounted
  // for the lifetime of this pane, including on reconnect.
  useThreadFamily(environmentId, threadId);
  const family = useEnvironmentQuery(
    shell === null ? threadFamilies.familyAtom(environmentId, threadId) : null,
  );
  return (
    <div data-side-chat-pane className="flex min-h-0 flex-1 flex-col">
      <Link
        to="/$environmentId/$threadId"
        params={buildThreadRouteParams(threadRef)}
        className="self-end px-3 py-1 text-xs text-muted-foreground hover:underline"
      >
        Open full thread
      </Link>
      {shell === null ? (
        <p className="p-3 text-xs text-muted-foreground" role="status">
          {family.error ??
            (family.hasValue && !family.isPending
              ? "This thread is no longer available."
              : "Loading the thread…")}
        </p>
      ) : (
        <BackgroundThreadContext value>
          <ComposerHandleContext value={null}>
            <ChatView environmentId={environmentId} threadId={threadId} routeKind="server" />
          </ComposerHandleContext>
        </BackgroundThreadContext>
      )}
    </div>
  );
}
