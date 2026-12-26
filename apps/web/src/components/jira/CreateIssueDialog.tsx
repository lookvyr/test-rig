import { useState } from "react";
import { jiraEnvironment } from "../../state/jira";
import { useEnvironmentQuery } from "../../state/query";
import { PullRequestSelect as Select } from "../pull-requests/PullRequestSelect";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogPopup,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { AssigneePicker, LabelEditor } from "./IssueControls";
import { createDrafts, moveCreateDraft, type CreateDraft } from "./issueDrafts";
import { mergeLabels, type IssueSource } from "./issueList";
import { useJiraAction } from "./useJiraAction";

const empty: CreateDraft = {
  title: "",
  description: "",
  labels: [],
  labelText: "",
  type: "",
  person: null,
};

export function CreateIssueDialog({
  sources,
  initial,
  onClose,
  onCreated,
}: {
  sources: readonly IssueSource[];
  initial: IssueSource | undefined;
  onClose: () => void;
  onCreated: (source: IssueSource, key: string) => void;
}) {
  const [selected, setSelected] = useState(
    () =>
      initial ?? sources.find((s) => createDrafts.useDrafts.getState().has(s.id)) ?? sources[0]!,
  );
  // A disappearing connection must never redirect a pending submission to another project.
  const source = sources.find((s) => s.id === selected.id);
  const { connection, scope } = source ?? selected;
  const drafts = createDrafts.useDrafts();
  const draft = drafts.get(selected.id) ?? empty;
  const { title, description, labels, labelText, type, person } = draft;
  function change(patch: Partial<CreateDraft>) {
    const current = createDrafts.useDrafts.getState().get(selected.id) ?? empty;
    createDrafts.put(selected.id, { ...current, ...patch });
  }
  const { binding, environmentId } = connection;
  const options = useEnvironmentQuery(
    source
      ? jiraEnvironment.options({
          environmentId,
          input: { bindingId: binding.id, project: scope.key },
        })
      : null,
  );
  const types = options.data?.issueTypes ?? [];
  const issueTypeId = type
    ? types.find((t) => t.id === type)?.id
    : (types.find((t) => t.name === "Task") ?? types[0])?.id;
  const create = useJiraAction(environmentId, jiraEnvironment.create);
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value && !create.busy) onClose();
      }}
    >
      <DialogPopup showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>New Jira issue</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <form
            id="create-jira-issue"
            className="space-y-4 text-xs font-medium"
            onSubmit={(event) => {
              event.preventDefault();
              if (!source || !title.trim() || !issueTypeId || create.busy) return;
              void create.submit(
                {
                  bindingId: binding.id,
                  project: scope.key,
                  issueTypeId,
                  title: title.trim(),
                  description,
                  labels: mergeLabels(labels, labelText),
                  assigneeId: person?.id,
                },
                (result) => {
                  createDrafts.put(source.id, null, draft);
                  onCreated(source, result.key);
                },
              );
            }}
          >
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.55fr)] gap-3">
              <label className="flex flex-col gap-1.5">
                Project
                <Select
                  disabled={create.busy}
                  value={selected.id}
                  onChange={(e) => {
                    const next = sources.find((s) => s.id === e.target.value);
                    if (!next) return;
                    if (source) moveCreateDraft(source, next);
                    setSelected(next);
                    create.clearError();
                  }}
                >
                  {!source && (
                    <option disabled value={selected.id}>
                      {scope.key} · Disconnected
                    </option>
                  )}
                  {sources.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.scope.key} · {s.scope.name}
                      {sources.length > 1 ? ` · ${s.origin}` : ""}
                      {s.id !== selected.id && drafts.has(s.id) ? " · Draft" : ""}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="flex flex-col gap-1.5">
                Issue type
                <Select
                  aria-label="Issue type"
                  value={issueTypeId ?? ""}
                  onChange={(e) => change({ type: e.target.value })}
                  disabled={!types.length || create.busy}
                >
                  {type && !issueTypeId && (
                    <option disabled value="">
                      Choose a type…
                    </option>
                  )}
                  {types.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </Select>
              </label>
            </div>
            <label className="flex flex-col gap-1.5">
              Title
              <Input
                autoFocus
                required
                maxLength={255}
                value={title}
                placeholder="What needs to change?"
                disabled={create.busy}
                onChange={(e) => change({ title: e.target.value })}
              />
            </label>
            <label className="flex flex-col gap-1.5">
              Description
              <Textarea
                rows={4}
                maxLength={65536}
                className="w-full font-normal [&_textarea]:max-h-52"
                value={description}
                placeholder="Add details in Markdown…"
                disabled={create.busy}
                onChange={(e) => change({ description: e.target.value })}
              />
            </label>
            <div className="flex flex-wrap items-center gap-3">
              Assignee
              <AssigneePicker
                connection={connection}
                project={scope.key}
                value={person}
                disabled={create.busy || !source}
                onSelect={(person) => change({ person })}
                placeholder="Project default"
              />
            </div>
            <fieldset disabled={create.busy} className="min-w-0 space-y-1.5">
              <div>Labels</div>
              <LabelEditor
                text={labelText}
                setText={(labelText) => change({ labelText })}
                labels={labels}
                setLabels={(labels) => change({ labels })}
                suggestions={options.data?.labels ?? []}
              />
            </fieldset>
            {!source ? (
              <p role="alert" className="text-destructive">
                This project is no longer connected.
              </p>
            ) : (
              (create.error || options.error || (options.data && !types.length)) && (
                <p role="alert" className="text-destructive">
                  {create.error ?? options.error ?? "No issue types are available to create."}
                </p>
              )
            )}
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button
            variant="ghost"
            disabled={create.busy}
            onClick={() => {
              createDrafts.put(selected.id, null);
              onClose();
            }}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="create-jira-issue"
            disabled={!source || create.busy || !title.trim() || !issueTypeId}
          >
            {create.busy ? "Creating…" : "Create issue"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
