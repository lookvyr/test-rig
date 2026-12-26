import type { JiraChange, JiraDetail, JiraPerson, JiraStatus } from "@t3tools/contracts";
import {
  BookmarkIcon,
  BugIcon,
  CheckIcon,
  ChevronDownIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CircleIcon,
  CopyPlusIcon,
  PlusIcon,
  SquareCheckIcon,
  TagIcon,
  UserRoundIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { mergeLabels } from "./issueList";
import { cn } from "../../lib/utils";
import { jiraEnvironment, type JiraConnection } from "../../state/jira";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuTrigger, MenuPopup, MenuItem } from "../ui/menu";
import { Popover, PopoverTrigger, PopoverPopup } from "../ui/popover";

export function IssueTypeIcon({ type, className }: { type: string; className?: string }) {
  const [Icon, color] = ((name: string) => {
    if (name.includes("epic")) return [ZapIcon, "text-violet-500"] as const;
    if (name.includes("story"))
      return [BookmarkIcon, "text-emerald-600 dark:text-emerald-400"] as const;
    if (name.includes("bug")) return [BugIcon, "text-red-500"] as const;
    if (name.includes("sub")) return [CopyPlusIcon, "text-blue-500"] as const;
    return [SquareCheckIcon, "text-blue-500"] as const;
  })(type.toLowerCase());
  return <Icon aria-label={type} className={cn("size-3.5 shrink-0", color, className)} />;
}

export function StatusIcon({
  status,
  className,
}: {
  status?: JiraStatus | undefined;
  className?: string;
}) {
  const Icon = !status
    ? CircleDashedIcon
    : status.category === "done"
      ? CircleCheckIcon
      : status.category === "inProgress"
        ? CircleDotIcon
        : CircleIcon;
  return (
    <Icon
      className={cn(
        "size-3.5 shrink-0",
        status?.category === "done"
          ? "text-emerald-600 dark:text-emerald-400"
          : status?.category === "inProgress"
            ? "text-blue-500 dark:text-blue-400"
            : "text-muted-foreground",
        className,
      )}
    />
  );
}
export function StatusBadge({ status }: { status: JiraStatus }) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium",
        status.category === "done"
          ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
          : status.category === "inProgress"
            ? "bg-blue-500/10 text-blue-700 dark:text-blue-300"
            : "bg-muted text-muted-foreground",
      )}
    >
      <StatusIcon status={status} className="size-3" />
      <span className="truncate">{status.name}</span>
    </span>
  );
}
type Save = (change: JiraChange) => Promise<boolean>;
export function StatusMenu({
  issue,
  save,
  disabled,
}: {
  issue: JiraDetail;
  save: Save;
  disabled: boolean;
}) {
  if (!issue.transitions.length) return <StatusBadge status={issue.status} />;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            className="gap-1 px-1"
            disabled={disabled}
            aria-label={`Change status, currently ${issue.status.name}`}
          />
        }
      >
        <StatusBadge status={issue.status} />
        <ChevronDownIcon className="size-3 text-muted-foreground" />
      </MenuTrigger>
      <MenuPopup align="start" className="min-w-44">
        {issue.transitions.map((t) => {
          const duplicate = issue.transitions.some(
            (other) => other.id !== t.id && other.to.name === t.to.name,
          );
          const current = t.to.name === issue.status.name;
          return (
            <MenuItem
              key={t.id}
              disabled={current && !duplicate}
              onClick={() => void save({ kind: "transition", transitionId: t.id })}
            >
              <StatusIcon status={t.to} />
              {t.to.name}
              {duplicate && (
                <span className="text-xs text-muted-foreground">
                  · {t.name} (#{t.id})
                </span>
              )}
              {current && <CheckIcon className="ml-auto" />}
            </MenuItem>
          );
        })}
      </MenuPopup>
    </Menu>
  );
}

export function Avatar({ person }: { person: JiraPerson | null }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-5 shrink-0 select-none items-center justify-center rounded-full text-[9px] font-semibold uppercase",
        person ? "bg-sky-500/12 text-sky-700 dark:text-sky-300" : "bg-muted text-muted-foreground",
      )}
    >
      {person ? (
        person.name
          .trim()
          .split(/\s+/u)
          .slice(0, 2)
          .map((part) => part[0])
          .join("")
      ) : (
        <UserRoundIcon className="size-3" />
      )}
    </span>
  );
}

export function AssigneePicker({
  connection,
  project,
  value,
  onSelect,
  disabled,
  placeholder = "Unassigned",
}: {
  connection: JiraConnection;
  project: string;
  value: JiraPerson | null;
  onSelect?: (person: JiraPerson | null) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const query = useDebouncedValue(term.trim(), 250);
  const options = useEnvironmentQuery(
    open
      ? jiraEnvironment.options({
          environmentId: connection.environmentId,
          input: { bindingId: connection.binding.id, project, query: query || undefined },
        })
      : null,
  );
  const people = options.data?.assignees ?? [];
  const choose = (person: JiraPerson | null) => {
    setOpen(false);
    onSelect?.(person);
  };
  const content = (
    <>
      <Avatar person={value} />
      <span className="min-w-0 truncate">{value?.name ?? placeholder}</span>
    </>
  );
  if (!onSelect) return <span className="inline-flex items-center gap-2 text-xs">{content}</span>;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setTerm("");
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            aria-label={`Assignee, ${value?.name ?? placeholder}`}
            className="min-w-0 max-w-full justify-start px-1.5 text-xs"
          />
        }
      >
        {content}
        <ChevronDownIcon className="size-3 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverPopup align="start" width="sm" padding="compact">
        <Input
          autoFocus
          size="sm"
          placeholder="Find a person…"
          aria-label="Find an assignee"
          value={term}
          onChange={(e) => setTerm(e.target.value)}
        />
        <div className="mt-2 max-h-52 space-y-0.5 overflow-y-auto">
          {!term && (
            <Button
              variant="ghost"
              size="sm"
              className="w-full justify-start"
              onClick={() => choose(null)}
            >
              <Avatar person={null} />
              {placeholder}
            </Button>
          )}
          {people.map((person) => (
            <Button
              key={person.id}
              variant="ghost"
              size="sm"
              className="w-full justify-start"
              onClick={() => choose(person)}
            >
              <Avatar person={person} />
              <span className="truncate">{person.name}</span>
              {value?.id === person.id && <CheckIcon className="ml-auto" />}
            </Button>
          ))}
          {!people.length && (
            <p className="p-2 text-xs text-muted-foreground">
              {options.error ?? (options.isPending ? "Loading…" : "No assignable people found.")}
            </p>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function LabelChips({ labels }: { labels: readonly string[] }) {
  return labels.map((label) => (
    <span
      key={label}
      className="inline-flex max-w-full items-center truncate rounded-md bg-muted/80 px-1.5 py-0.5 text-[11px] text-muted-foreground"
      title={label}
    >
      {label}
    </span>
  ));
}

export function LabelEditor({
  labels,
  text,
  setText,
  setLabels,
  suggestions,
}: {
  labels: readonly string[];
  setLabels: (next: string[]) => void;
  text: string;
  setText: (value: string) => void;
  suggestions: readonly string[];
}) {
  const id = useId();
  function add(value: string) {
    setLabels(mergeLabels(labels, value));
    setText("");
  }
  return (
    <div className="space-y-2">
      {labels.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {labels.map((label) => (
            <button
              type="button"
              key={label}
              aria-label={`Remove label ${label}`}
              onClick={() => setLabels(labels.filter((l) => l !== label))}
              className="inline-flex max-w-full items-center gap-1 rounded-md border bg-muted px-1.5 py-0.5 text-xs hover:text-destructive"
            >
              <span className="truncate">{label}</span>
              <XIcon className="size-3" />
            </button>
          ))}
        </div>
      )}
      <div className="flex items-center gap-1.5">
        <Input
          size="sm"
          maxLength={255}
          list={id}
          value={text}
          placeholder="Add a label…"
          aria-label="Add a label"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(event) => {
            if (!event.nativeEvent.isComposing && ["Enter", ",", " "].includes(event.key)) {
              event.preventDefault();
              add(text);
            }
          }}
        />
        <datalist id={id}>
          {suggestions
            .filter((l) => !labels.includes(l))
            .map((l) => (
              <option key={l} value={l} />
            ))}
        </datalist>
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          disabled={!text.trim()}
          aria-label="Add label"
          onClick={() => add(text)}
        >
          <PlusIcon />
        </Button>
      </div>
    </div>
  );
}

export function IssueLabels({
  connection,
  issue,
  save,
  disabled,
}: {
  connection: JiraConnection;
  issue: JiraDetail;
  save: Save;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [labels, setLabels] = useState<string[]>([]);
  const [text, setText] = useState("");
  const pickers = useEnvironmentQuery(
    open
      ? jiraEnvironment.options({
          environmentId: connection.environmentId,
          input: { bindingId: connection.binding.id, project: issue.project },
        })
      : null,
  );
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <LabelChips labels={issue.labels} />
      {issue.permissions.editLabels && (
        <Popover
          open={open}
          onOpenChange={(next) => {
            if (next) {
              setLabels([...issue.labels]);
              setText("");
            }
            setOpen(next);
          }}
        >
          <PopoverTrigger
            render={
              <Button
                variant="ghost-muted"
                size="xs"
                disabled={disabled}
                aria-label="Edit labels"
              />
            }
          >
            {issue.labels.length ? (
              <PlusIcon />
            ) : (
              <>
                <TagIcon />
                Add labels
              </>
            )}
          </PopoverTrigger>
          <PopoverPopup align="start" width="sm" padding="compact">
            <div className="mb-2 text-xs font-medium">Labels</div>
            <LabelEditor
              text={text}
              setText={setText}
              labels={labels}
              setLabels={setLabels}
              suggestions={pickers.data?.labels ?? []}
            />
            <div className="mt-3 flex justify-end gap-1">
              <Button variant="ghost" size="xs" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button
                size="xs"
                disabled={disabled}
                onClick={async () => {
                  if (await save({ kind: "labels", value: mergeLabels(labels, text) }))
                    setOpen(false);
                }}
              >
                Save labels
              </Button>
            </div>
          </PopoverPopup>
        </Popover>
      )}
    </div>
  );
}
