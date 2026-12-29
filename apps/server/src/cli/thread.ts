import {
  CommandId,
  MessageId,
  ModelSelection,
  NonNegativeInt,
  ORCHESTRATION_V2_WS_METHODS as rpc,
  RunId,
  ThreadId,
  WS_METHODS,
  isListedThreadLineage,
  liveQuestionRequestIds,
  type OrchestrationProjectShell,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2UserInputQuestion,
  type ProviderOptionSelection,
  type RuntimeMode,
  type ServerProvider,
} from "@t3tools/contracts";
import { modelSelectionCommandType, withLegacyUltracodeEffort } from "@t3tools/shared/model";
import * as Console from "effect/Console";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import { Argument, Command, Flag } from "effect/cli";

import { invalidOptionSelections, providerConstraints } from "../mcp/OrchestratorMcpService.ts";
import { isTerminalRunStatus } from "../orchestration-v2/ThreadManagementService.ts";
import { outputRequestProblem } from "../orchestration-v2/runOutput.ts";
import { projectLocationFlags } from "./config.ts";
import {
  ThreadCliError,
  type ThreadClient,
  threadError,
  withThreadClient,
} from "./threadConnection.ts";

const report = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.tapError((error) =>
      error instanceof ThreadCliError ? Console.error(error.message) : Effect.void,
    ),
  );
const json = (value: unknown) => Console.log(JSON.stringify(value));
const uuid = SecureRandom.SecureRandom.pipe(
  Effect.flatMap((crypto) => crypto.uuidV4()),
  Effect.orDie,
);
const newCommandId = uuid.pipe(Effect.map((id) => CommandId.make(`cli:${id}`)));
const newMessageId = uuid.pipe(Effect.map((id) => MessageId.make(`message:${id}`)));
const decodeThreadId = Schema.decodeUnknownEffect(ThreadId);
const decodeModel = Schema.decodeUnknownEffect(ModelSelection);
const decodeRunId = Schema.decodeUnknownEffect(RunId);
const decodeOutputSchema = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
);
const toThreadId = (id: string) =>
  decodeThreadId(id).pipe(
    Effect.mapError(() => threadError("Supply a thread ID from test-rig thread list.")),
  );
const readThread = (client: ThreadClient, threadId: ThreadId) =>
  client[rpc.getThreadProjection]({ threadId }).pipe(
    Effect.timeout("15 seconds"),
    Effect.mapError(() =>
      threadError(`Could not read thread ${threadId}. Check the ID and that Test Rig is running.`),
    ),
  );
const readShell = (client: ThreadClient) =>
  client[rpc.subscribeShell]({}).pipe(
    Stream.filter((item) => item.kind === "snapshot"),
    Stream.runHead,
    Effect.timeout("15 seconds"),
    Effect.flatMap((head) =>
      Option.isSome(head) && head.value.kind === "snapshot"
        ? Effect.succeed(head.value.snapshot)
        : threadError("Test Rig did not send a project snapshot."),
    ),
  );

export function projectAt(
  path: Path.Path,
  projects: ReadonlyArray<OrchestrationProjectShell>,
  idOrPath: string,
) {
  const byId = projects.find((project) => project.id === idOrPath);
  if (byId) return byId;
  const folder = path.resolve(idOrPath);
  const matches = projects
    .filter((project) => {
      const relative = path.relative(project.workspaceRoot, folder);
      return (
        relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative)
      );
    })
    .sort((a, b) => b.workspaceRoot.length - a.workspaceRoot.length);
  if (matches.length > 1 && matches[0]?.workspaceRoot === matches[1]?.workspaceRoot) return;
  return matches[0];
}

const projectContext = Effect.fn("cli.thread.project")(function* (
  client: ThreadClient,
  input: string,
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const shell = yield* readShell(client);
  const root = shell.projects.some((project) => project.id === input)
    ? input
    : yield* fs.realPath(input).pipe(Effect.orElseSucceed(() => input));
  const project = projectAt(path, shell.projects, root);
  if (!project)
    return yield* threadError(
      "No unique project found. Use a project ID or a path inside its folder.",
    );
  return { shell, project };
});

interface ModelFlags {
  readonly provider: Option.Option<string>;
  readonly model: Option.Option<string>;
  readonly option: ReadonlyArray<string>;
}

export const modelFromFlags = Effect.fn("cli.thread.modelFromFlags")(function* (input: ModelFlags) {
  if (Option.isNone(input.provider) && Option.isNone(input.model) && input.option.length === 0)
    return;
  if (Option.isNone(input.provider) || Option.isNone(input.model)) {
    return yield* threadError(
      "Pass --provider and --model together when setting a model or its options.",
    );
  }
  const options: ProviderOptionSelection[] = [];
  for (const entry of input.option) {
    const split = entry.indexOf("=");
    const id = split < 1 ? "" : entry.slice(0, split).trim();
    const text = entry.slice(split + 1).trim();
    if (!id || !text || options.some((option) => option.id === id)) {
      return yield* threadError("Give each --option a unique key and nonempty value as key=value.");
    }
    options.push({ id, value: text === "true" ? true : text === "false" ? false : text });
  }
  return yield* decodeModel({
    instanceId: input.provider.value,
    model: input.model.value,
    ...(options.length ? { options } : {}),
  }).pipe(Effect.mapError(() => threadError("Invalid model or provider instance.")));
});

export const resolveThreadModel = Effect.fn("cli.thread.resolveThreadModel")(function* (
  providers: ReadonlyArray<ServerProvider>,
  requested: ModelSelection | null,
  runtimeMode: RuntimeMode,
) {
  const usable = (row: ServerProvider) =>
    (row.driver === "codex" || row.driver === "claudeAgent" || row.driver === "githubCopilot") &&
    providerConstraints(row, true).length === 0 &&
    (!row.supportedRuntimeModes?.length || row.supportedRuntimeModes.includes(runtimeMode));
  const provider = requested
    ? providers.find((row) => row.instanceId === requested.instanceId && usable(row))
    : providers.find((row) => usable(row) && row.models.length > 0);
  if (!provider) {
    const details = providers
      .filter((row) => !requested || row.instanceId === requested.instanceId)
      .map((row) => {
        const reason = !row.enabled
          ? "disabled"
          : !row.installed
            ? "executable unavailable"
            : row.auth.status === "unauthenticated"
              ? "sign-in required"
              : row.status === "error"
                ? "health check failed"
                : !row.models.length
                  ? "no models available"
                  : "permission mode unavailable";
        return `${row.instanceId} (${reason})`;
      });
    return yield* threadError(
      `Choose an available Codex or Claude Code instance supporting ${runtimeMode}. ${details.join(", ") || "No matching instance is configured."}`,
    );
  }
  const advertised = requested
    ? provider.models.find((model) => model.slug === requested.model)
    : (provider.models.find((model) => model.isDefault) ?? provider.models[0]);
  if (!advertised)
    return yield* threadError(
      "This model is unavailable on that provider. Specify --provider and --model.",
    );
  const descriptors = advertised.capabilities?.optionDescriptors;
  const options = withLegacyUltracodeEffort(descriptors, requested?.options);
  const errors = invalidOptionSelections(options ?? [], descriptors ?? []);
  if (errors.length) return yield* threadError(errors.join(" "));
  return {
    instanceId: provider.instanceId,
    model: advertised.slug,
    ...(options === undefined ? {} : { options }),
  };
});

const readMessage = Effect.fn("cli.thread.readMessage")(function* (
  input: string,
  schema: Option.Option<string>,
) {
  const text =
    input === "-"
      ? yield* (yield* Stdio.Stdio).stdin.pipe(Stream.decodeText(), Stream.mkString)
      : input;
  if (!text.trim()) return yield* threadError("The message is empty.");
  if (Option.isNone(schema)) return { text };
  const fs = yield* FileSystem.FileSystem;
  const outputSchema = yield* fs.readFileString(schema.value).pipe(
    Effect.flatMap(decodeOutputSchema),
    Effect.mapError(() => threadError("--output-schema must name a readable JSON Schema file.")),
  );
  const problem = outputRequestProblem(outputSchema, { text });
  if (problem) return yield* threadError(problem);
  return { text, outputSchema };
});

export function cliAnswer(question: OrchestrationV2UserInputQuestion, text: string) {
  if (question.isSecret || (question.multiSelect && (question.minSelections ?? 1) > 1)) return;
  const option = question.options.find((item) => item.label === text || item.value === text);
  const value = option?.value ?? option?.label;
  if (value !== undefined) return question.multiSelect ? [value] : value;
  return question.allowCustomAnswer === false ? undefined : text;
}

function pendingInput(projection: OrchestrationV2ThreadProjection) {
  const questions = liveQuestionRequestIds(projection);
  const blocking = projection.runtimeRequests.filter(
    (request) =>
      request.status === "pending" &&
      request.isBlocking !== false &&
      !questions.includes(request.id),
  );
  return { questions, blocking };
}

const latestRun = (projection: OrchestrationV2ThreadProjection) =>
  projection.runs.reduce<OrchestrationV2Run | undefined>(
    (latest, next) => (!latest || next.ordinal > latest.ordinal ? next : latest),
    undefined,
  );

function answerFor(projection: OrchestrationV2ThreadProjection, text: string) {
  const { questions, blocking } = pendingInput(projection);
  if (blocking.length || questions.length > 1) return false;
  if (!questions.length) return null;
  const requestId = questions[0]!;
  for (const item of projection.turnItems) {
    if (item.type !== "user_input_request" || item.requestId !== requestId) continue;
    const question = item.questions[0];
    if (!question || item.questions.length !== 1) return false;
    const answer = cliAnswer(question, text);
    if (answer === undefined) return false;
    return { requestId, answers: { [question.id]: answer }, runId: item.runId };
  }
  return false;
}

/** A wake can finish a delegated result. A later user message must never satisfy an earlier wait. */
export function threadOutcome(projection: OrchestrationV2ThreadProjection, requested: RunId) {
  const first = projection.runs.find((run) => run.id === requested);
  if (!first) return "missing";
  let current = first;
  const related = new Set([requested]);
  for (const run of [...projection.runs].sort((a, b) => a.ordinal - b.ordinal)) {
    if (run.ordinal <= first.ordinal) continue;
    const sent = projection.messages.find((message) => message.id === run.userMessageId);
    const source =
      sent?.delegatedCompletion?.parentRunId ??
      run.restartContinuationOfRunId ??
      run.usageLimitContinuationOfRunId ??
      sent?.notification?.sourceRunId;
    if (source && related.has(source)) {
      current = run;
      related.add(run.id);
    } else if (sent?.createdBy === "user" || sent?.senderThreadId) break;
  }
  const waitingOnChild =
    current.status === "completed" &&
    projection.subagents.some(
      (task) =>
        task.runId === current.id &&
        task.completionWake === "always" &&
        (["pending", "running", "waiting"].includes(task.status) ||
          task.completionDelivery?.state === "pending" ||
          task.completionDelivery?.state === "claimed"),
    );
  const { questions, blocking } = pendingInput(projection);
  const waiting = !isTerminalRunStatus(current.status) || waitingOnChild;
  if (waiting && !questions.length && !blocking.length) return;
  const status = waiting ? "waiting" : current.status;
  const message = projection.messages.findLast(
    (row) => row.runId === current.id && row.role === "assistant" && !row.streaming,
  );
  const failure = projection.turnItems.findLast(
    (row) => row.runId === current.id && row.type === "error",
  );
  const output = first.output ?? current.output;
  return {
    threadId: projection.thread.id,
    runId: current.id,
    status,
    reply: status === "completed" ? (message?.text ?? null) : null,
    error:
      status !== "waiting" && status !== "completed" && failure?.type === "error"
        ? failure.failure.message
        : null,
    ...(output ? { output: output.value } : {}),
  };
}

interface WaitFlags {
  readonly json: boolean;
  readonly timeout: number;
}

const finish = Effect.fn("cli.thread.wait")(function* (
  client: ThreadClient,
  threadId: ThreadId,
  runId: RunId,
  flags: WaitFlags,
) {
  // First snapshot + subsequent lifecycle events avoid polling and close the read/subscribe gap.
  const result = yield* client[rpc.subscribeThread]({ threadId, acceptBoundedSnapshot: true }).pipe(
    Stream.filter(
      (item) =>
        item.kind === "snapshot" ||
        (item.kind === "event" &&
          [
            "run.updated",
            "runtime-request.updated",
            "subagent.updated",
            "run.output-submitted",
            "provider-turn.updated",
          ].includes(item.event.type)),
    ),
    Stream.mapEffect((item) =>
      item.kind === "snapshot" ? Effect.succeed(item.projection) : readThread(client, threadId),
    ),
    Stream.map((projection) => threadOutcome(projection, runId)),
    Stream.filter((outcome) => outcome !== undefined),
    Stream.runHead,
    Effect.timeout(`${flags.timeout} seconds`),
    Effect.catchTag("TimeoutError", () =>
      threadError(
        `Timed out waiting for ${runId}. Work continues. Run test-rig thread wait ${threadId} --run ${runId}.`,
      ),
    ),
  );
  if (Option.isNone(result) || result.value === "missing" || !result.value) {
    return yield* threadError("That run is unavailable in the thread's recent history.");
  }
  const outcome = result.value;
  if (flags.json) yield* json(outcome);
  else if ("output" in outcome) yield* json(outcome.output);
  else if (outcome.reply) yield* Console.log(outcome.reply);
  if (outcome.status === "waiting") {
    return yield* new ThreadCliError({
      exitCode: 2,
      message: `Open ${threadId} in Test Rig to respond.`,
    });
  }
  if (outcome.status !== "completed")
    return yield* threadError(`Run ${outcome.runId} ended with status ${outcome.status}.`);
});

const common = {
  ...projectLocationFlags,
  json: Flag.Boolean("json").pipe(Flag.withDefault(false), Flag.withDescription("Print JSON.")),
};
const target = {
  ...common,
  thread: Argument.String("thread").pipe(Argument.withDescription("Thread ID.")),
};
const timeout = Flag.Int("timeout").pipe(
  Flag.withSchema(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 86400 }))),
  Flag.withDefault(1800),
  Flag.withDescription("Seconds to wait for a run. Timing out leaves the run active."),
);
const delivery = {
  wait: Flag.Boolean("wait").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Wait for the reply. Input needed exits 2."),
  ),
  timeout,
  outputSchema: Flag.String("output-schema").pipe(
    Flag.optional,
    Flag.withDescription("Ask for data matching this JSON Schema file."),
  ),
};
const model = {
  provider: Flag.String("provider").pipe(
    Flag.optional,
    Flag.withDescription("Codex or Claude Code instance ID. Supply with --model."),
  ),
  model: Flag.String("model").pipe(
    Flag.optional,
    Flag.withDescription("Model slug for --provider."),
  ),
  option: Flag.String("option").pipe(
    Flag.atLeast(0),
    Flag.withDescription("Repeat for model options as key=value."),
  ),
};
const messageArgument = Argument.String("message").pipe(
  Argument.withDescription("Message text, or - to read standard input."),
);

const list = Command.make("list", {
  ...common,
  project: Flag.String("project").pipe(
    Flag.withDefault("."),
    Flag.withDescription("Project ID or path. Defaults to this directory."),
  ),
}).pipe(
  Command.withDescription("List a project's visible threads, newest first."),
  Command.withHandler((flags) =>
    withThreadClient(flags, false, (client) =>
      Effect.gen(function* () {
        const { shell, project } = yield* projectContext(client, flags.project);
        const threads = shell.threads
          .filter(
            (row) =>
              row.projectId === project.id &&
              row.archivedAt === null &&
              isListedThreadLineage(row.lineage),
          )
          .sort((a, b) => DateTime.toEpochMillis(b.updatedAt) - DateTime.toEpochMillis(a.updatedAt))
          .map((row) => ({
            threadId: row.id,
            projectId: row.projectId,
            title: row.title,
            status: row.status,
            branch: row.branch,
            group: row.group ?? null,
            modelSelection: row.modelSelection,
            activeRunId: row.activeRunId,
            latestRunId: row.latestRunId,
            waitingForInput: !!row.pendingRuntimeRequest,
            updatedAt: DateTime.formatIso(row.updatedAt),
            pullRequests: row.pullRequests ?? [],
          }));
        if (flags.json) return yield* json(threads);
        for (const row of threads) {
          yield* Console.log(
            `${row.threadId}  ${(row.waitingForInput ? "needs input" : row.status).padEnd(12)} ${row.title}`,
          );
        }
      }),
    ).pipe(report),
  ),
);

const show = Command.make("show", {
  ...target,
  messages: Flag.Int("messages").pipe(
    Flag.withSchema(NonNegativeInt),
    Flag.withDefault(10),
    Flag.withDescription("Number of recent messages."),
  ),
}).pipe(
  Command.withDescription("Show the latest run and recent conversation."),
  Command.withHandler((flags) =>
    withThreadClient(flags, false, (client) =>
      Effect.gen(function* () {
        const threadId = yield* toThreadId(flags.thread);
        const projection = yield* readThread(client, threadId);
        const thread = projection.thread;
        const run = latestRun(projection);
        const { questions, blocking } = pendingInput(projection);
        const messages =
          flags.messages === 0
            ? []
            : projection.messages.slice(-flags.messages).map((message) => ({
                role: message.role,
                text: message.text,
                runId: message.runId,
                createdAt: DateTime.formatIso(message.createdAt),
              }));
        const status = run?.status ?? "idle";
        if (flags.json)
          return yield* json({
            threadId,
            title: thread.title,
            projectId: thread.projectId,
            group: thread.group ?? null,
            branch: thread.branch,
            worktreePath: thread.worktreePath,
            modelSelection: thread.modelSelection,
            runtimeMode: thread.runtimeMode,
            interactionMode: thread.interactionMode,
            runId: run?.id ?? null,
            status,
            waitingForInput: questions.length + blocking.length > 0,
            ...(run?.output ? { output: run.output.value } : {}),
            messages,
          });
        yield* Console.log(`${thread.title}  [${status}]  ${threadId}`);
        for (const row of messages) yield* Console.log(`${row.role}  ${row.text}`);
        if (run?.output) yield* json(run.output.value);
        if (questions.length + blocking.length)
          yield* Console.log("Waiting for input in Test Rig.");
      }),
    ).pipe(report),
  ),
);

const configure = Command.make("configure", { ...target, ...model }).pipe(
  Command.withDescription("Show or change a thread's provider, model and options."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const requested = yield* modelFromFlags(flags);
      const threadId = yield* toThreadId(flags.thread);
      return yield* withThreadClient(flags, requested !== undefined, (client) =>
        Effect.gen(function* () {
          let { thread } = yield* readThread(client, threadId);
          if (requested) {
            if (thread.archivedAt !== null)
              return yield* threadError("Restore this thread before configuring it.");
            const { providers } = yield* client[WS_METHODS.serverGetConfig]({});
            const selection = yield* resolveThreadModel(providers, requested, thread.runtimeMode);
            yield* client[rpc.dispatchCommand]({
              commandId: yield* newCommandId,
              threadId,
              type: modelSelectionCommandType(thread.providerInstanceId, selection),
              modelSelection: selection,
            });
            thread = (yield* readThread(client, threadId)).thread;
          }
          if (flags.json) return yield* json(thread.modelSelection);
          const { instanceId, model: slug, options = [] } = thread.modelSelection;
          yield* Console.log(
            [`${instanceId}/${slug}`, ...options.map((row) => `${row.id}=${row.value}`)].join("  "),
          );
        }),
      );
    }).pipe(report),
  ),
);

const start = Command.make("start", {
  ...common,
  ...model,
  ...delivery,
  project: Argument.String("project").pipe(
    Argument.withDescription("Project ID or path inside a project."),
  ),
  message: messageArgument.pipe(Argument.optional),
  title: Flag.String("title").pipe(
    Flag.optional,
    Flag.withDescription("Initial title. With no message, create an idle thread."),
  ),
  generateTitle: Flag.Boolean("generate-title").pipe(
    Flag.withDefault(false),
    Flag.withDescription("Generate a title from the message."),
  ),
  worktree: Flag.String("worktree").pipe(
    Flag.optional,
    Flag.withDescription("Base ref for a new Git worktree."),
  ),
  branch: Flag.String("branch").pipe(
    Flag.optional,
    Flag.withDescription("Branch name for the new worktree."),
  ),
}).pipe(
  Command.withDescription("Create a local Auto thread and optionally send the first message."),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const requested = yield* modelFromFlags(flags);
      const message = Option.isSome(flags.message)
        ? yield* readMessage(flags.message.value, flags.outputSchema)
        : undefined;
      const title = Option.isSome(flags.title)
        ? flags.title.value.trim()
        : Array.from(message?.text.trim().split(/[\r\n\u2028\u2029]/u, 1)[0] ?? "")
            .slice(0, 100)
            .join("");
      if (!title) return yield* threadError("Provide a first message or a nonempty --title.");
      if (!message && (flags.generateTitle || flags.wait || Option.isSome(flags.outputSchema))) {
        return yield* threadError("--generate-title, --wait and --output-schema need a message.");
      }
      if (Option.isNone(flags.worktree) && Option.isSome(flags.branch))
        return yield* threadError("--branch needs --worktree.");
      return yield* withThreadClient(flags, true, (client) =>
        Effect.gen(function* () {
          const { project } = yield* projectContext(client, flags.project);
          const { providers } = yield* client[WS_METHODS.serverGetConfig]({});
          const selection = yield* resolveThreadModel(
            providers,
            requested ?? project.defaultModelSelection,
            "auto",
          );
          const messageId = yield* newMessageId;
          const { threadId, projection } = yield* client[rpc.launchThread]({
            commandId: yield* newCommandId,
            projectId: project.id,
            title,
            creationSource: "server",
            generateTitle: flags.generateTitle,
            modelSelection: selection,
            runtimeMode: "auto",
            interactionMode: "default",
            workspaceStrategy: Option.isSome(flags.worktree)
              ? {
                  type: "worktree",
                  baseRef: flags.worktree.value,
                  ...Option.match(flags.branch, {
                    onNone: () => ({}),
                    onSome: (branch) => ({ branch }),
                  }),
                }
              : { type: "root" },
            ...(message === undefined
              ? {}
              : { initialMessage: { ...message, messageId, attachments: [] } }),
          });
          const runId = projection.runs.find((run) => run.userMessageId === messageId)?.id ?? null;
          if (message && !runId)
            return yield* threadError(
              `Created ${threadId}. Check its first message in Test Rig before retrying.`,
            );
          if (flags.wait && runId) {
            if (!flags.json) yield* Console.error(`Thread ${threadId}`);
            return yield* finish(client, threadId, runId, flags);
          }
          return yield* flags.json
            ? json({ threadId, projectId: project.id, runId, title: projection.thread.title })
            : Console.log(threadId);
        }),
      );
    }).pipe(report),
  ),
);

const send = Command.make("send", { ...target, ...delivery, message: messageArgument }).pipe(
  Command.withDescription(
    "Send a new turn after current work or answer one pending public question.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadId = yield* toThreadId(flags.thread);
      const message = yield* readMessage(flags.message, flags.outputSchema);
      return yield* withThreadClient(flags, true, (client) =>
        Effect.gen(function* () {
          const projection = yield* readThread(client, threadId);
          if (projection.thread.archivedAt !== null)
            return yield* threadError("Restore this thread before sending.");
          const answer = answerFor(projection, message.text);
          if (answer === false || (answer && "outputSchema" in message)) {
            return yield* new ThreadCliError({
              exitCode: 2,
              message: "Resolve this request in Test Rig before sending another message.",
            });
          }
          const commandId = yield* newCommandId;
          if (answer) {
            const { runId, requestId, answers } = answer;
            yield* client[rpc.dispatchCommand]({
              type: "runtime-request.respond",
              createdBy: "user",
              creationSource: "server",
              threadId,
              commandId,
              requestId,
              answers,
            });
            if (flags.wait && runId) return yield* finish(client, threadId, runId, flags);
            return yield* flags.json
              ? json({ threadId, runId, requestId, delivery: "answered" })
              : Console.log("Answered.");
          }
          const messageId = yield* newMessageId;
          yield* client[rpc.dispatchCommand]({
            type: "message.dispatch",
            threadId,
            commandId,
            messageId,
            ...message,
            attachments: [],
            createdBy: "user",
            creationSource: "server",
            dispatchMode: { type: "queue_after_active" },
          });
          const after = yield* readThread(client, threadId);
          const run = after.runs.find((row) => row.userMessageId === messageId);
          if (!run)
            return yield* threadError(
              `Message accepted by ${threadId}. Check its status before retrying.`,
            );
          if (flags.wait) return yield* finish(client, threadId, run.id, flags);
          const delivery = run.status === "queued" ? "queued" : "started";
          return yield* flags.json
            ? json({ threadId, runId: run.id, delivery })
            : Console.log(`${delivery}  ${run.id}`);
        }),
      );
    }).pipe(report),
  ),
);

const wait = Command.make("wait", {
  ...target,
  timeout,
  run: Flag.String("run").pipe(
    Flag.optional,
    Flag.withDescription("Run ID. Defaults to the latest run."),
  ),
}).pipe(
  Command.withDescription("Wait for the result of a recent run. Exit 2 if it needs input."),
  Command.withHandler((flags) =>
    withThreadClient(flags, false, (client) =>
      Effect.gen(function* () {
        const threadId = yield* toThreadId(flags.thread);
        const runId = Option.isSome(flags.run)
          ? yield* decodeRunId(flags.run.value).pipe(
              Effect.mapError(() => threadError("Invalid run ID.")),
            )
          : latestRun(yield* readThread(client, threadId))?.id;
        if (!runId) return yield* threadError("This thread has no runs yet.");
        return yield* finish(client, threadId, runId, flags);
      }),
    ).pipe(report),
  ),
);

export const threadCommand = Command.make("thread").pipe(
  Command.withDescription("Manage threads in the running local Test Rig app."),
  Command.withSubcommands([list, start, show, send, configure, wait]),
);
