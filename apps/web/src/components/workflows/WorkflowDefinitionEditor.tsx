import { useEnvironmentScope } from "../../state/session";
import type { FileContents } from "@pierre/diffs";
import { Editor } from "@pierre/diffs/editor";
import { EditProvider, File, Virtualizer } from "@pierre/diffs/react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WorkflowDefinitionProblem } from "@t3tools/contracts/workflow";
import {
  isAtomCommandInterrupted,
  atomCommandFailureMessage,
} from "@t3tools/client-runtime/state/runtime";
import { useBlocker } from "@tanstack/react-router";
import { FileCode2Icon, PlusIcon } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";

import { ensureLocalApi } from "../../localApi";
import { useTheme } from "../../hooks/useTheme";
import { useDiffTheme } from "../../hooks/useDiffTheme";
import { PREFERRED_HIGHLIGHTER } from "../../lib/syntaxHighlighting";
import { cn, isMacPlatform } from "../../lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { DiffWorkerPoolProvider } from "../DiffWorkerPoolProvider";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import newWorkflow from "./newWorkflow.js.template?raw";
import {
  type DiskChange,
  diskChange,
  isSaveChord,
  staleAfterSave,
} from "./WorkflowDefinitionEditor.logic";
import { WorkflowsEmpty } from "./WorkflowsEmpty";

type Marker = Parameters<Editor<undefined>["setMarkers"]>[0][number];
const normalizeLineBreaks = (text: string) => text.replace(/\r\n?/g, "\n");

const fileOf = (path: string, contents: string, revision: number): FileContents => ({
  name: path,
  contents,
  cacheKey: `workflow-definition:${path}:${revision}:${contents.length}`,
});

/** A problem that names a line, as a squiggle under that line. */
const markersOf = (problems: ReadonlyArray<WorkflowDefinitionProblem>): Array<Marker> =>
  problems.flatMap((problem) =>
    problem.line === undefined
      ? []
      : [
          {
            start: { line: problem.line - 1, character: 0 },
            end: { line: problem.line - 1, character: Number.MAX_SAFE_INTEGER },
            severity: "error" as const,
            message: problem.message,
            source: "workflows",
          },
        ],
  );

function ProblemList({
  title,
  problems,
}: {
  readonly title: string;
  readonly problems: ReadonlyArray<WorkflowDefinitionProblem>;
}) {
  return (
    <div role="alert" className="shrink-0 border-b bg-destructive/4 px-4 py-2 text-xs">
      <p className="font-medium text-destructive-foreground">{title}</p>
      <ul className="mt-1 max-h-32 space-y-1 overflow-auto text-muted-foreground">
        {problems.map((problem) => (
          <li key={`${problem.line}:${problem.message}`} className="whitespace-pre-wrap">
            {problem.line === undefined ? null : (
              <span className="font-mono text-foreground">
                <>
                  Line <>{problem.line}</>:
                </>{" "}
              </span>
            )}
            {problem.message}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Surface({
  environmentId,
  name,
  path,
  source,
  revision,
  onDisk,
  draft,
  offline,
  onDelete,
  onClose,
  actions,
}: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly path: string;
  readonly source: string;
  readonly revision: number;
  /** Why the file on disk is not what runs, when it is not. */
  readonly onDisk: ReadonlyArray<WorkflowDefinitionProblem>;
  /** What a file that is not on disk yet starts as. */
  readonly draft?: string;
  /** The environment is away: the draft stays, and nothing is sent until it is back. */
  readonly offline: boolean;
  /** Take the file away, saying whether it went. Absent where that cannot be done. */
  readonly onDelete?: (() => Promise<boolean>) | undefined;
  /** Leave the file for the list. */
  readonly onClose: () => void;
  /** Where in the page's header the file's status and its actions go. */
  readonly actions: HTMLElement | null;
}) {
  const { resolvedTheme } = useTheme();
  const diffThemeName = useDiffTheme(resolvedTheme);
  const canSave = useEnvironmentScope(environmentId, "terminal:operate");
  const save = useAtomCommand(serverEnvironment.saveWorkflowDefinition, {
    label: "workflow definition save",
  });
  // What the draft started from. The file on disk moving past it is someone else's edit.
  const [baseline, setBaseline] = useState(source);
  // The file as this editor last took note of it, so only a real change on disk is acted on: after
  // a save, `source` is still the old text until the server's answer is read again.
  const [seen, setSeen] = useState(source);
  // The disk text that changed under the person's edits, until they settle it.
  const [staleAt, setStaleAt] = useState<DiskChange | null>(null);
  const stale = staleAt !== null;
  const [shown, setShown] = useState(() => fileOf(path, draft ?? source, revision));
  const [edited, setEdited] = useState<string | null>(draft ?? null);
  const [problems, setProblems] = useState<ReadonlyArray<WorkflowDefinitionProblem>>([]);
  // The last save wrote the file, so its problems are why it does not run, not why it was refused.
  const [written, setWritten] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // The text a save in flight is writing, so its own echo from disk is told from a real change.
  const [savingText, setSavingText] = useState<string | null>(null);
  const saving = savingText !== null;
  const [savedOnce, setSavedOnce] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // Set once the file is deleted, so leaving it does not ask about a draft of a file that is gone.
  const released = useRef(false);
  // A delete answered after the user moved on (this editor is keyed by file) must not close what is open now.
  const mounted = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a pending delete reply has to know whether this editor is still the one on screen
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [seenRevision, setSeenRevision] = useState(revision);
  // The editor can emit uniform line endings when Undo restores text from a mixed-ending file.
  const normalizedBaseline = normalizeLineBreaks(baseline);
  const matchesBaseline = (text: string) => normalizeLineBreaks(text) === normalizedBaseline;
  const dirty = edited !== null && !matchesBaseline(edited);
  const adopt = () => {
    setBaseline(source);
    setShown(fileOf(path, source, revision));
    setEdited(null);
    setProblems([]);
    setFailure(null);
    setSavedOnce(false);
    setStaleAt(null);
  };
  if (source !== seen) {
    setSeen(source);
    // With nothing of the person's own in the editor, it follows the file.
    const change = diskChange({ source, baseline, dirty, saving: savingText });
    if (change === "stale") setStaleAt({ source });
    else if (change === "settle") setStaleAt(null);
    else if (change === "follow") adopt();
  }
  // Why a saved file did not run is old news once the server loads it cleanly.
  if (revision !== seenRevision) {
    setSeenRevision(revision);
    if (written && onDisk.length === 0) setProblems([]);
  }

  const saveNow = async () => {
    if (!dirty || saving || deleting || offline || !canSave || edited === null) return;
    // Saving over a change on disk that was already shown is a choice. One that lands while this
    // save is out is not, and stays shown.
    const overwrote = staleAt;
    setSavingText(edited);
    setFailure(null);
    const result = await save({ environmentId, input: { name, source: edited } });
    setSavingText(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setFailure(atomCommandFailureMessage(result));
      }
      return;
    }
    setProblems(result.value.problems);
    setWritten(result.value.changed);
    if (!result.value.changed) return;
    setBaseline(edited);
    setStaleAt((now) => staleAfterSave(now, overwrote));
    setSavedOnce(true);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (!isSaveChord(event, isMacPlatform(navigator.platform))) return;
    event.preventDefault();
    if (!event.repeat) void saveNow();
  };
  const deleteNow = async () => {
    if (onDelete === undefined || deleting || saving) return;
    // Busy from the dialog on, so a save cannot slip in while it asks.
    setDeleting(true);
    const gone = await onDelete();
    setDeleting(false);
    if (!gone || !mounted.current) return;
    released.current = true;
    onClose();
  };
  // Leaving with an unsaved draft, by a link in the app or by closing the tab, asks first.
  useBlocker({
    shouldBlockFn: async () =>
      dirty &&
      !released.current &&
      !(await ensureLocalApi().dialogs.confirm(
        `Leave without saving? Your changes to this file are lost.`,
      )),
    enableBeforeUnload: () => dirty && !released.current,
  });

  const [editor] = useState(
    () =>
      new Editor<undefined>({
        onChange: (file) => setEdited(file.contents),
      }),
  );
  useEffect(() => () => editor.cleanUp(), [editor]);
  useEffect(() => {
    if (editor.getFile()) editor.setMarkers(markersOf(problems));
  }, [editor, problems]);
  // Undo over an external edit releases the old baseline and follows the file again.
  if (stale && !saving && edited !== null && !dirty) adopt();
  const status = offline
    ? `Not connected`
    : saving
      ? `Checking…`
      : dirty
        ? `Unsaved changes`
        : savedOnce && problems.length === 0 && onDisk.length === 0 && failure === null
          ? `Saved and running`
          : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      {actions === null
        ? null
        : createPortal(
            <>
              <span className="shrink-0 text-xs text-muted-foreground" role="status">
                {canSave || offline ? status : `Read-only`}
              </span>
              {canSave && onDelete !== undefined ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={saving || deleting || offline}
                  onClick={() => void deleteNow()}
                >
                  Delete
                </Button>
              ) : null}
              {canSave ? (
                <Button
                  size="sm"
                  disabled={!dirty || saving || deleting || offline}
                  onClick={() => void saveNow()}
                >
                  Save
                </Button>
              ) : null}
            </>,
            actions,
          )}
      {stale ? (
        <div role="status" className="flex shrink-0 items-center gap-3 border-b px-4 py-2 text-xs">
          <span className="min-w-0 flex-1 text-muted-foreground">
            The file changed on disk while you were editing. Saving replaces that change.
          </span>
          <Button size="xs" variant="outline" disabled={saving} onClick={adopt}>
            Load the file and drop my changes
          </Button>
        </div>
      ) : null}
      {onDisk.length > 0 && problems.length === 0 ? (
        <ProblemList
          title="The file on disk does not load. The last version that did keeps running."
          problems={onDisk}
        />
      ) : null}
      {problems.length > 0 ? (
        <ProblemList
          title={
            written
              ? `Saved, but it does not run yet.`
              : `Not saved. Nothing changed on the server.`
          }
          problems={problems}
        />
      ) : null}
      {failure === null ? null : (
        <ProblemList title="Could not save" problems={[{ message: failure }]} />
      )}
      <EditProvider editor={editor}>
        <Virtualizer
          className="min-h-0 flex-1 overflow-auto"
          config={{ overscrollSize: 600, intersectionObserverMargin: 1200 }}
        >
          <File
            file={shown}
            // A draft stays editable while the permission is briefly unknown, so it is not lost.
            contentEditable={canSave || dirty}
            options={{
              disableFileHeader: true,
              overflow: "scroll",
              theme: diffThemeName,
              preferredHighlighter: PREFERRED_HIGHLIGHTER,
              themeType: resolvedTheme,
            }}
            className="min-h-full"
          />
        </Virtualizer>
      </EditProvider>
    </div>
  );
}

/**
 * The files that define this server's workflows: the list of them, or `file` in an editor. A
 * `file` the folder does not have yet is a new one, which exists once it is saved.
 */
export default function WorkflowDefinitionEditor({
  environmentId,
  grouped,
  file,
  away,
  onOpen,
  actions,
}: {
  readonly environmentId: EnvironmentId;
  readonly grouped: boolean;
  readonly file: string | null;
  /** The environment's name while it is not connected. */
  readonly away: string | null;
  readonly onOpen: (file: string | null) => void;
  readonly actions: HTMLElement | null;
}) {
  const query = useEnvironmentQuery(
    serverEnvironment.workflowDefinition({ environmentId, input: {} }),
  );
  const canChange = useEnvironmentScope(environmentId, "terminal:operate");
  const remove = useAtomCommand(serverEnvironment.deleteWorkflowDefinition, {
    label: "workflow definition delete",
  });
  const [naming, setNaming] = useState<string | null>(null);
  // What the last delete said, on the page it belongs to: the file, or the list once it is gone.
  const [refusal, setRefusal] = useState<{
    readonly at: string | null;
    readonly problems: ReadonlyArray<WorkflowDefinitionProblem>;
    readonly deleted: boolean;
  } | null>(null);
  // Data already read stays on screen through a failed refresh or a dropped connection.
  if (!query.data) {
    if (away !== null) {
      return (
        <WorkflowsEmpty
          title={`${away} is not connected`}
          description="Its workflows show again when it reconnects. Pick another environment to see its runs."
        />
      );
    }
    if (query.error) {
      return <WorkflowsEmpty title="Could not read the workflow files" description={query.error} />;
    }
    return (
      <p className="p-6 text-sm text-muted-foreground" role="status">
        Loading the workflow files…
      </p>
    );
  }
  const { directory, single, files, problems, revision } = query.data;
  const open = (next: string | null) => {
    setRefusal(null);
    onOpen(next);
  };
  const begin = () => {
    const wanted = (naming ?? "").trim();
    if (wanted === "") return;
    setNaming(null);
    open(/\.(ts|mts|js|mjs)$/.test(wanted) ? wanted : `${wanted}.ts`);
  };
  const removeFile = async (target: string) => {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      `Delete ${target}? The workflows it defines can no longer be started.`,
    );
    if (!confirmed) return false;
    const result = await remove({ environmentId, input: { name: target } });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setRefusal({
          at: target,
          problems: [{ message: atomCommandFailureMessage(result) }],
          deleted: false,
        });
      }
      return false;
    }
    const { changed } = result.value;
    setRefusal(
      result.value.problems.length === 0
        ? null
        : { at: changed ? null : target, problems: result.value.problems, deleted: changed },
    );
    return changed;
  };
  const refused = refusal !== null && refusal.at === file ? refusal : null;
  const between = (
    <>
      {away === null ? null : (
        <div role="status" className="shrink-0 border-b px-4 py-2 text-xs text-muted-foreground">
          {`${away} is not connected. What you write here stays, and saves once it is back.`}
        </div>
      )}
      {query.error === null || away !== null ? null : (
        <ProblemList
          title="Could not read the workflow files"
          problems={[{ message: query.error }]}
        />
      )}
      {problems.length === 0 && refused === null ? null : (
        <ProblemList
          title={
            refused !== null
              ? refused.deleted
                ? `Deleted, but what runs has not caught up yet.`
                : `Not deleted. Nothing changed on the server.`
              : `These files do not fit together. What ran before keeps running.`
          }
          problems={refused !== null ? refused.problems : problems}
        />
      )}
    </>
  );

  if (file !== null) {
    const shown = files.find((candidate) => candidate.name === file) ?? null;
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {between}
        <DiffWorkerPoolProvider>
          <Surface
            key={file}
            environmentId={environmentId}
            name={file}
            path={`${directory}/${file}`}
            source={shown?.source ?? ""}
            revision={revision}
            onDisk={shown?.problems ?? []}
            {...(shown === null ? { draft: newWorkflow } : {})}
            offline={away !== null}
            onDelete={single || shown === null ? undefined : () => removeFile(file)}
            onClose={() => onOpen(null)}
            actions={actions}
          />
        </DiffWorkerPoolProvider>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {between}
      <div
        className={cn(
          "scrollbar-gutter-both",
          grouped ? "contents" : "min-h-0 flex-1 overflow-auto",
        )}
      >
        <div className={grouped ? "space-y-3" : "mx-auto w-full max-w-3xl space-y-3 p-4 sm:p-6"}>
          <div className="flex items-start gap-3">
            {grouped ? (
              <code className="min-w-0 flex-1 self-center break-all text-xs text-muted-foreground">
                {directory}
              </code>
            ) : (
              <p className="min-w-0 flex-1 text-xs text-muted-foreground">
                <>
                  Every file in <code className="font-mono text-foreground">{directory}</code>{" "}
                  defines workflows. A change to one is picked up without a restart.
                </>
              </p>
            )}
            {single || !canChange ? null : naming === null ? (
              <Button size="sm" variant="outline" onClick={() => setNaming("")}>
                <PlusIcon />
                New file
              </Button>
            ) : (
              <form
                className="flex shrink-0 items-center gap-1"
                onSubmit={(event) => {
                  event.preventDefault();
                  begin();
                }}
              >
                <Input
                  dir="ltr"
                  autoFocus
                  size="sm"
                  aria-label="File name"
                  placeholder="release.ts"
                  value={naming}
                  onChange={(event) => setNaming(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setNaming(null);
                  }}
                />
                <Button size="sm" type="submit" variant="outline">
                  Create
                </Button>
              </form>
            )}
          </div>
          {files.length === 0 ? (
            <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
              No workflows yet. Make the first file here, or ask an agent to write one in that
              folder.
            </p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {files.map((candidate) => (
                <li key={candidate.name}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-3 px-3 py-2.5 text-start hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    onClick={() => open(candidate.name)}
                  >
                    <FileCode2Icon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-mono text-sm">{candidate.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {candidate.workflows.length === 0
                          ? `Defines no workflows`
                          : candidate.workflows.map((tag) => tag.replace(/@\d+$/, "")).join(", ")}
                      </span>
                    </span>
                    {candidate.problems.length > 0 ? (
                      <span className="shrink-0 text-xs font-medium text-destructive-foreground">
                        Does not load
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
