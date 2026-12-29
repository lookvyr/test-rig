import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { ComposerHandleContext } from "../../composerHandleContext";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { environmentThreadDetails, threadFamilies, useThreadFamily } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import { resolveThreadSyncPhase } from "../../threadSync";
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
  // Older workflow threads can be omitted from the shell snapshot. Keep their family mounted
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
            <WorkflowChat threadRef={threadRef} />
          </ComposerHandleContext>
        </BackgroundThreadContext>
      )}
    </div>
  );
}

function WorkflowChat({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const threadSyncPhase = useAtomValue(
    environmentThreadDetails.stateAtom(threadRef),
    ({ data, status }) =>
      resolveThreadSyncPhase({ shellExists: true, detailExists: Option.isSome(data), status }),
  );
  return (
    <ChatView
      environmentId={threadRef.environmentId}
      threadId={threadRef.threadId}
      routeKind="server"
      threadSyncPhase={threadSyncPhase}
    />
  );
}
