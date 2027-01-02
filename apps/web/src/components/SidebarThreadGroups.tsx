import { THREAD_CONTEXT_DRAG_TYPE, THREAD_GROUP_DRAG_TYPE } from "./chat/threadContextDrag";
import { captainOfMenu, groupThreadsFor } from "@t3tools/client-runtime/state/captain";
import {
  useMoveToCaptain,
  captainMenuItem,
  readCaptains,
  threadRefsOf,
} from "../hooks/useMoveToCaptain";
import {
  scopeProjectRef,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/models";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  sameThreadGroup,
  type ContextMenuItem,
  type EnvironmentId,
  type SetThreadGroupCommand,
  type ThreadGroup,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { ChevronRightIcon, EllipsisIcon, FolderIcon, ShieldQuestionIcon } from "lucide-react";
import { lazy, Suspense, useCallback, useMemo, useState } from "react";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { readThreadActionState, resolveSnoozeChoice } from "../hooks/useThreadActionMenu";
import type { useNewThreadHandler } from "../hooks/useHandleNewThread";
import type { useThreadActions } from "../hooks/useThreadActions";
import { cn, randomUUID } from "../lib/utils";
import { readLocalApi } from "../localApi";
import { readProject, readThreadShell } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { useThreadSelectionStore } from "../threadSelectionStore";
import {
  eligibleForGroupAction,
  groupable,
  groupRoster,
  membershipMenu,
  type GroupAction,
  type GroupHeader,
  type MembershipControls,
} from "./Sidebar.groups";
import { resolveSnoozePresets, snoozeWakeDescription } from "./Sidebar.snooze";
import { snoozeChildren } from "./threadActionMenu.logic";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { toastManager } from "./ui/toast";

const ThreadGroupIcon = lazy(() => import("./ThreadGroupIcon"));
const ThreadGroupIconEditor = lazy(() =>
  import("./ThreadGroupIcon").then((module) => ({ default: module.ThreadGroupIconEditor })),
);

const refOf = (thread: Thread) => scopeThreadRef(thread.environmentId, thread.id);
const collapsedSchema = Schema.Array(Schema.String);
const empty: readonly string[] = [];

interface GroupPrompt {
  title: string;
  description: string;
  accept: string;
  initialName?: string;
  initialIcon?: ThreadGroup["icon"];
  targets?: readonly Thread[];
  submit: (name: string, icon: ThreadGroup["icon"]) => Promise<boolean>;
}

function ConfirmGroupChange({
  prompt,
  close,
  scopedProjectKeys,
}: {
  prompt: GroupPrompt;
  close: () => void;
  scopedProjectKeys: ReadonlySet<string> | null;
}) {
  const [name, setName] = useState(prompt.initialName ?? "");
  const [icon, setIcon] = useState<ThreadGroup["icon"] | null>(prompt.initialIcon);
  const [busy, setBusy] = useState(false);
  const valid =
    icon !== null &&
    (prompt.initialName === undefined || (name.trim().length > 0 && !/\p{Cc}/u.test(name)));
  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    const result = await settlePromise(() => prompt.submit(name.trim(), icon ?? undefined));
    setBusy(false);
    if (result._tag === "Success" && result.value) close();
    if (result._tag === "Failure")
      toastManager.add({
        type: "error",
        title: "Could not update group",
        description: "Check your connection and try again.",
      });
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogPopup className="max-w-md">
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{prompt.title}</DialogTitle>
            <DialogDescription>{prompt.description}</DialogDescription>
          </DialogHeader>
          {prompt.initialName !== undefined || prompt.targets ? (
            <DialogPanel className="space-y-3">
              {prompt.initialName !== undefined ? (
                <Input
                  autoFocus
                  onFocus={(event) => event.target.select()}
                  aria-label="Group name"
                  placeholder="Group name"
                  value={name}
                  maxLength={80}
                  disabled={busy}
                  onChange={(event) => setName(event.target.value)}
                />
              ) : null}
              {prompt.initialName !== undefined ? (
                <Suspense fallback={null}>
                  <ThreadGroupIconEditor
                    initial={prompt.initialIcon}
                    onChange={setIcon}
                    disabled={busy}
                  />
                </Suspense>
              ) : null}
              {prompt.targets ? (
                <ul className="max-h-56 overflow-auto rounded-lg border border-border/70 divide-y divide-border/60">
                  {prompt.targets.map((thread) => (
                    <li key={thread.id} className="flex flex-col gap-0.5 px-3 py-2 text-sm">
                      <span className="wrap-anywhere">{thread.title}</span>
                      <span className="text-xs text-muted-foreground">
                        {
                          readProject(scopeProjectRef(thread.environmentId, thread.projectId))
                            ?.title
                        }
                        {scopedProjectKeys &&
                        !scopedProjectKeys.has(`${thread.environmentId}:${thread.projectId}`) ? (
                          <span className="ml-2 font-medium text-amber-700 dark:text-amber-400">
                            Outside filter
                          </span>
                        ) : null}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </DialogPanel>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !valid}>
              {busy ? "Updating…" : prompt.accept}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

const actionLabels = {
  pin: "Pin",
  unpin: "Unpin",
  settle: "Settle",
  unsettle: "Un-settle",
  snooze: "Snooze",
  wake: "Wake",
} as const;

export function useSidebarGroups({
  environmentId,
  handleNewThread,
  scopedProjectKeys,
  threads,
  actions,
  timestampFormat,
}: {
  environmentId: EnvironmentId | null;
  handleNewThread: ReturnType<typeof useNewThreadHandler>;
  scopedProjectKeys: ReadonlySet<string> | null;
  threads: readonly Thread[];
  actions: ReturnType<typeof useThreadActions>;
  timestampFormat: TimestampFormat;
}) {
  const [prompt, setPrompt] = useState<GroupPrompt | null>(null);
  const [promptEnvironment, setPromptEnvironment] = useState(environmentId);
  if (promptEnvironment !== environmentId) {
    setPromptEnvironment(environmentId);
    setPrompt(null);
  }
  const [folded, setFolded] = useLocalStorage(
    "test-rig:sidebar:collapsed-groups:" + (environmentId ?? "off"),
    empty,
    collapsedSchema,
  );
  const collapsed = useMemo(() => new Set(folded), [folded]);
  const toggle = useCallback(
    (id: string) => {
      setFolded((current) =>
        current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
      );
    },
    [setFolded],
  );
  const roster = useMemo(() => groupRoster(threads, environmentId), [threads, environmentId]);
  const moveToCaptain = useMoveToCaptain();
  const setGroup = useAtomCommand(threadEnvironment.setGroup, { reportFailure: false });
  const changeMembership = useCallback(
    async (members: readonly Thread[], change: SetThreadGroupCommand["change"]) => {
      const first = members[0];
      if (!first || !environmentId || !members.every((thread) => groupable(thread, environmentId)))
        return false;
      const result = await setGroup({
        environmentId,
        input: {
          threadId: first.id,
          expectedGroup: first.group ?? null,
          change,
          additional: members
            .slice(1)
            .map((thread) => ({ threadId: thread.id, expectedGroup: thread.group ?? null })),
        },
      });
      if (result._tag === "Failure") {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: "Could not update group",
          description:
            error instanceof Error ? error.message : "Review the selected threads and try again.",
        });
        return false;
      }
      const id =
        change.kind === "move" || change.kind === "create"
          ? change.group.id
          : change.kind === "dissolve"
            ? first.group?.id
            : undefined;
      if (id !== undefined) setFolded((current) => current.filter((value) => value !== id));
      useThreadSelectionStore
        .getState()
        .removeFromSelection(members.map((thread) => scopedThreadKey(refOf(thread))));
      return true;
    },
    [environmentId, setGroup, setFolded],
  );

  const membership = useMemo<MembershipControls | undefined>(() => {
    if (!environmentId) return undefined;
    return {
      menu(members) {
        if (
          !members.length ||
          !members.every(
            (thread) =>
              groupable(thread, environmentId) &&
              readThreadActionState(thread, new Date().toISOString()).canOperate,
          )
        )
          return undefined;
        return membershipMenu(members, roster);
      },
      async run(members, id) {
        if (id === "group:new") {
          setPrompt({
            title: "New thread group",
            description: "Group related threads across projects on this machine.",
            initialName: "",
            accept: "Create group",
            targets: members,
            submit: (name, icon) =>
              changeMembership(members, {
                kind: "create",
                group: { id: randomUUID(), name, ...(icon ? { icon } : {}) },
              }),
          });
          return false;
        }
        if (id === "group:remove") return changeMembership(members, { kind: "remove" });
        if (!id.startsWith("group:move:")) return false;
        const group = roster.get(id.slice("group:move:".length))?.[0]?.group;
        return group ? changeMembership(members, { kind: "move", group }) : false;
      },
    };
  }, [environmentId, roster, changeMembership]);

  const openMenu = useCallback(
    async (group: ThreadGroup, position: { x: number; y: number }) => {
      const api = readLocalApi();
      const members = roster.get(group.id);
      const first = members?.[0];
      if (!api || !members || !first) return;
      const now = new Date();
      const states = members.map((thread) => readThreadActionState(thread, now.toISOString()));
      if (!states[0]?.canOperate) return;
      const presets = resolveSnoozePresets(now, timestampFormat);
      const targets = new Map<GroupAction, Thread[]>();
      const items: ContextMenuItem[] = [];
      const projects = new Map(
        members.map((thread) => {
          const ref = scopeProjectRef(thread.environmentId, thread.projectId);
          return [thread.projectId, { ref, title: readProject(ref)?.title }] as const;
        }),
      );
      const destinations = [...projects.values()]
        .filter((project) => project.title !== undefined)
        .toSorted((a, b) => a.title!.localeCompare(b.title!));
      if (destinations.length) {
        items.push({
          id: "draft",
          label: "New draft in group",
          icon: "plus",
          children: destinations.map((project, index) => ({
            id: `draft:${index}`,
            label: project.title!,
          })),
        });
      }
      const captains = readCaptains().filter((lead) => groupThreadsFor(members, lead).length > 0);
      const moveItem = captainMenuItem(captains);
      if (moveItem) items.push(moveItem);
      for (const action of ["pin", "unpin", "snooze", "wake", "settle", "unsettle"] as const) {
        const eligible = members.filter((_, index) =>
          eligibleForGroupAction(action, states[index]!),
        );
        if (!eligible.length) continue;
        targets.set(action, eligible);
        items.push({
          id: action,
          label: actionLabels[action] + " (" + eligible.length + ")",
          separatorBefore: items.length === 1 && items[0]?.id === "draft",
          ...(action === "snooze" ? { children: snoozeChildren(presets) } : {}),
        });
      }
      items.push(
        { id: "rename", label: "Rename group…", separatorBefore: items.length > 0, icon: "pencil" },
        { id: "dissolve", label: "Ungroup…" },
      );
      const result = await settlePromise(() => api.contextMenu.show(items, position));
      if (result._tag === "Failure" || !result.value) return;
      const choice = result.value;
      if (choice.startsWith("captain:")) {
        const lead = captainOfMenu(choice, readCaptains());
        if (!lead) return;
        const current = members.flatMap((member) => {
          const thread = readThreadShell(refOf(member));
          return thread && sameThreadGroup(group, thread.group) ? [thread] : [];
        });
        await moveToCaptain(threadRefsOf(groupThreadsFor(current, lead)), { to: lead.id });
        return;
      }
      if (choice.startsWith("draft:")) {
        const project = destinations[Number(choice.slice("draft:".length))];
        if (!project) return;
        const opened = await settlePromise(() =>
          handleNewThread(project.ref, { initialGroup: group }),
        );
        if (opened._tag === "Failure")
          toastManager.add({
            type: "error",
            title: "Could not open the group draft",
            description: "Check that the project is available and try again.",
          });
        return;
      }
      if (choice === "rename" || choice === "dissolve") {
        const rename = choice === "rename";
        setPrompt({
          title: rename ? "Rename group" : "Ungroup “" + group.name + "”?",
          description: rename
            ? "The name and icon apply to every member, including archived threads."
            : "This removes the group from every project. All conversations, pins and worktrees are kept.",
          ...(rename ? { initialName: group.name, initialIcon: group.icon } : {}),
          accept: rename ? "Rename" : "Ungroup",
          submit: (name, icon) =>
            changeMembership(
              [first],
              rename ? { kind: "rename", name, icon: icon ?? null } : { kind: "dissolve" },
            ),
        });
        return;
      }
      const action = choice.startsWith("snooze:") ? "snooze" : (choice as GroupAction);
      const selected = targets.get(action);
      if (!selected) return;
      const preset = action === "snooze" ? await resolveSnoozeChoice(choice, presets) : null;
      if (action === "snooze" && !preset) return;
      const label = actionLabels[action];
      setPrompt({
        title:
          label +
          " " +
          selected.length +
          " " +
          (selected.length === 1 ? "thread" : "threads") +
          "?",
        description:
          "Only the listed members of “" +
          group.name +
          "” will change." +
          (preset
            ? " Snoozed until " +
              snoozeWakeDescription(preset.snoozedUntil, new Date(), timestampFormat) +
              "."
            : ""),
        accept: label,
        targets: selected,
        submit: async () => {
          if (
            selected.some((thread) => {
              const current = readThreadShell(refOf(thread));
              return (
                !current ||
                !groupable(current, environmentId) ||
                !sameThreadGroup(group, current.group) ||
                !eligibleForGroupAction(
                  action,
                  readThreadActionState(current, new Date().toISOString()),
                )
              );
            })
          ) {
            toastManager.add({
              type: "warning",
              title: "The group changed",
              description: "Open the group menu again to review the current threads.",
            });
            return true;
          }
          const run = (thread: Thread) => {
            const ref = refOf(thread);
            switch (action) {
              case "pin":
                return actions.pinThread(ref);
              case "unpin":
                return actions.unpinThread(ref);
              case "snooze":
                return actions.snoozeThread(ref, preset!.snoozedUntil);
              case "wake":
                return actions.unsnoozeThread(ref);
              case "settle":
                return actions.settleThread(ref);
              case "unsettle":
                return actions.unsettleThread(ref);
            }
          };
          const failed: string[] = [];
          for (const thread of selected) {
            if ((await run(thread))._tag === "Failure") failed.push(thread.title);
          }
          if (failed.length)
            toastManager.add({
              type: "error",
              title: "Could not update " + failed.length + " of " + selected.length + " threads",
              description: failed.join(", "),
            });
          return true;
        },
      });
    },
    [
      actions,
      changeMembership,
      environmentId,
      handleNewThread,
      roster,
      timestampFormat,
      moveToCaptain,
    ],
  );

  return {
    membership,
    collapsed,
    toggle,
    openMenu,
    dialog:
      prompt && environmentId ? (
        <ConfirmGroupChange
          prompt={prompt}
          scopedProjectKeys={scopedProjectKeys}
          close={() => setPrompt(null)}
        />
      ) : null,
  };
}

export function SidebarThreadGroup({
  item,
  onToggle,
  onMenu,
}: {
  item: GroupHeader;
  onToggle: (id: string) => void;
  onMenu: (group: ThreadGroup, position: { x: number; y: number }) => void;
}) {
  const { heading, collapsed, members, attention } = item;
  const count = members.length;
  const attentionLabel =
    attention === 1 ? "1 thread needs attention" : `${attention} threads need attention`;
  return (
    <li
      className="group/folder flex list-none items-center gap-0.5 rounded-md hover:bg-sidebar-row-hover"
      data-thread-selection-safe
      data-testid="sidebar-thread-group"
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(heading, { x: event.clientX, y: event.clientY });
      }}
    >
      <button
        type="button"
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md py-2 pl-2 pr-1 text-left text-[13px] font-medium text-sidebar-foreground"
        onClick={() => onToggle(heading.id)}
        draggable
        onDragStart={(event) => {
          event.dataTransfer.setData(
            THREAD_CONTEXT_DRAG_TYPE,
            JSON.stringify(threadRefsOf(members)),
          );
          event.dataTransfer.setData(THREAD_GROUP_DRAG_TYPE, heading.id);
          event.dataTransfer.effectAllowed = "copyMove";
        }}
        aria-expanded={!collapsed}
        aria-label={heading.name}
        aria-description={`${count} ${count === 1 ? "thread" : "threads"}, ${attentionLabel}`}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-muted-foreground transition-transform",
            !collapsed && "rotate-90",
          )}
        />
        {heading.icon ? (
          <Suspense
            fallback={
              <FolderIcon className="size-4 shrink-0 text-sidebar-muted-foreground" aria-hidden />
            }
          >
            <ThreadGroupIcon icon={heading.icon} />
          </Suspense>
        ) : (
          <FolderIcon className="size-4 shrink-0 text-sidebar-muted-foreground" aria-hidden />
        )}
        <span
          className="line-clamp-2 min-w-0 flex-1 leading-tight wrap-anywhere"
          title={heading.name}
        >
          {heading.name}
        </span>
        {attention ? (
          <span
            aria-label={attentionLabel}
            title={attentionLabel}
            className="flex items-center gap-1 rounded-md bg-amber-500/10 px-1 py-0.5 text-xs text-amber-700 dark:text-amber-400"
          >
            <ShieldQuestionIcon className="size-3.5" />
            {attention}
          </span>
        ) : null}
        <span className="text-[11px] tabular-nums text-sidebar-muted-foreground">{count}</span>
      </button>
      <button
        type="button"
        className="mr-1 grid size-6 shrink-0 cursor-pointer place-items-center rounded text-sidebar-muted-foreground hover:text-sidebar-foreground focus-visible:ring-1"
        aria-label={"Actions for " + heading.name}
        onClick={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          onMenu(heading, { x: bounds.left, y: bounds.bottom });
        }}
      >
        <EllipsisIcon aria-hidden className="size-4" />
      </button>
    </li>
  );
}
