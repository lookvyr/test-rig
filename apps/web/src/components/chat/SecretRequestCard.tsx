import {
  SECRET_REQUEST_DEFAULT_PLACEHOLDER,
  secretRequestAnswerInput,
  secretRequestDisplay,
  secretRequestFailureMessage,
  secretRequestPrivacyNote,
  type SecretRequestItem,
} from "@t3tools/client-runtime/secret-request";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  secretRequestPageUrl,
  type EnvironmentId,
  type SecretRequestAnswerInput,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import { CheckIcon, ExternalLinkIcon, LockIcon, MinusIcon, ShieldCheckIcon } from "lucide-react";
import { useId, useRef, useState, type FormEvent } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { WorkLogRow } from "./WorkLog";

/**
 * Inline card for a secret an agent asked the user for. The typed value lives
 * only in this component's state and the RPC payload: it is never logged,
 * toasted, or persisted, and the field clears once the answer is sent.
 */
export function SecretRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: SecretRequestItem;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
}) {
  const { item } = props;
  const display = secretRequestDisplay(item, props.visibility);
  if (display.kind === "answered" || display.kind === "pending-elsewhere") {
    const Icon =
      display.kind === "pending-elsewhere"
        ? LockIcon
        : display.outcome === "saved"
          ? CheckIcon
          : MinusIcon;
    return (
      <WorkLogRow
        data-v2-item-type={item.type}
        icon={<Icon className="size-3.5 text-icon-muted" aria-hidden />}
        label={
          <>
            {item.label} · {display.label}
          </>
        }
      />
    );
  }
  return (
    <PendingSecretRequestForm
      key={JSON.stringify([props.environmentId, item.threadId, item.id])}
      environmentId={props.environmentId}
      item={item}
    />
  );
}

function PendingSecretRequestForm(props: {
  readonly environmentId: EnvironmentId;
  readonly item: SecretRequestItem;
}) {
  const { item } = props;
  const inputId = useId();
  const errorId = useId();
  const privacyId = useId();
  const answer = useAtomCommand(serverEnvironment.answerSecretRequest, {
    label: "answer secret request",
    // The failure cause holds the request; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const [secret, setSecret] = useState("");
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Enter then a click can both run before a re-render; this guard is synchronous.
  const inFlight = useRef(false);
  // Only http(s) pages with a host: the agent chose this link.
  const page = item.url === undefined ? null : secretRequestPageUrl(item.url);

  const send = async (reply: SecretRequestAnswerInput["answer"]) => {
    const input = secretRequestAnswerInput(item, reply);
    if (input === null || inFlight.current) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    const result = await answer({ environmentId: props.environmentId, input }).finally(() => {
      inFlight.current = false;
      setSubmitting(false);
    });
    if (result._tag === "Success") {
      // The card switches to its answered row once the item updates.
      setSecret("");
      setValues({});
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      setError(secretRequestFailureMessage(squashAtomCommandFailure(result)));
    }
  };

  const reply: SecretRequestAnswerInput["answer"] =
    item.fields === undefined ? { type: "save", secret } : { type: "save", values };
  const canSave = secretRequestAnswerInput(item, reply) !== null;
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void send(reply);
  };

  const inputProps = {
    autoComplete: "off",
    autoCorrect: "off",
    autoCapitalize: "off",
    spellCheck: false,
    "data-1p-ignore": true,
    "data-lpignore": "true",
    "data-bwignore": true,
    disabled: submitting,
    "aria-invalid": error !== null || undefined,
    "aria-describedby": error !== null ? `${privacyId} ${errorId}` : privacyId,
  } as const;
  const save = (
    <Button type="submit" disabled={submitting || !canSave}>
      Save privately
    </Button>
  );
  return (
    <form
      data-v2-item-type={item.type}
      aria-label={item.label}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card p-4"
      onSubmit={onSubmit}
      autoComplete="off"
      // A click anywhere on the card targets its field, so a paste that
      // follows lands here rather than with the composer.
      onPointerDown={(event) => {
        if (!(event.target instanceof HTMLElement)) return;
        if (event.target.closest("input, button, a, label")) return;
        document.getElementById(inputId)?.focus();
      }}
    >
      <div className="flex min-w-0 flex-col gap-1">
        {item.fields === undefined ? (
          <label htmlFor={inputId} className="text-sm font-medium text-foreground">
            {item.label}
          </label>
        ) : (
          <p className="text-sm font-medium text-foreground">{item.label}</p>
        )}
        {item.reason.trim() ? <p className="text-sm text-muted-foreground">{item.reason}</p> : null}
      </div>
      {page !== null ? (
        <div className="flex min-w-0 flex-col items-start gap-1.5">
          <Button
            variant="outline"
            size="sm"
            render={<a href={page.href} target="_blank" rel="noopener noreferrer" />}
          >
            Open {page.host}
            <ExternalLinkIcon aria-hidden />
          </Button>
          <p className="font-mono text-xs wrap-anywhere text-muted-foreground">{page.href}</p>
        </div>
      ) : null}
      {item.fields === undefined ? (
        <div className="flex min-w-0 items-center gap-2">
          <div className="min-w-0 flex-1">
            <Input
              {...inputProps}
              id={inputId}
              type="password"
              placeholder={item.placeholder ?? SECRET_REQUEST_DEFAULT_PLACEHOLDER}
              value={secret}
              onChange={(event) => setSecret(event.currentTarget.value)}
            />
          </div>
          {save}
        </div>
      ) : (
        <>
          {item.fields.map((field, index) => {
            const id = index === 0 ? inputId : `${inputId}-${index}`;
            return (
              <div key={field.name} className="flex min-w-0 flex-col gap-1.5">
                <label className="text-sm font-medium text-foreground" htmlFor={id}>
                  {field.label}
                  {field.optional ? (
                    <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                      Optional
                    </span>
                  ) : null}
                </label>
                <Input
                  {...inputProps}
                  id={id}
                  type={field.secret === false ? "text" : "password"}
                  placeholder={field.placeholder}
                  required={!field.optional}
                  value={Object.hasOwn(values, field.name) ? (values[field.name] ?? "") : ""}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setValues((previous) => ({ ...previous, [field.name]: value }));
                  }}
                />
              </div>
            );
          })}
          <div className="flex justify-end">{save}</div>
        </>
      )}
      {error !== null ? (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex min-w-0 items-center justify-between gap-2">
        <p
          id={privacyId}
          className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
        >
          <ShieldCheckIcon className="size-3.5 shrink-0" aria-hidden />
          {secretRequestPrivacyNote(item)}
        </p>
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={submitting}
          onClick={() => void send({ type: "decline" })}
        >
          Decline
        </Button>
      </div>
    </form>
  );
}
