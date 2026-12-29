import { PositiveInt, type PullRequestCheck } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { PullRequestSyncReactor } from "../../../orchestration-v2/PullRequestSyncReactor.ts";
import {
  afterWrite,
  currentHead,
  gitHubContext,
  invalid,
  json,
  readPull,
  requestApproval,
  rest,
  revalidate,
  staleHead,
  type Repository,
} from "./client.ts";
import type { LogsInput, RetryInput } from "./tools.ts";

/** Never request the supplied URL. Only the numeric IDs of this repository's own jobs are usable. */
export function jobOf(repo: Repository, check: PullRequestCheck) {
  if (!check.url || !URL.canParse(check.url)) return null;
  const parsed = new URL(check.url);
  if (
    parsed.protocol !== "https:" ||
    parsed.host !== repo.host ||
    parsed.username ||
    parsed.password
  )
    return null;
  const match = /^\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)\/job\/(\d+)\/?$/u.exec(parsed.pathname);
  if (match?.[1]?.toLowerCase() !== repo.repository) return null;
  const runId = Number(match[2]),
    jobId = Number(match[3]);
  if (!Number.isSafeInteger(runId) || !Number.isSafeInteger(jobId) || runId <= 0 || jobId <= 0)
    return null;
  return {
    runId,
    jobId,
    url: `https://${repo.host}/${repo.repository}/actions/runs/${runId}/job/${jobId}`,
  };
}

function select(checks: ReadonlyArray<PullRequestCheck>, name?: string, failedOnly = false) {
  return checks.filter(
    (check) =>
      !check.placeholder &&
      (name === undefined || check.name === name) &&
      ((!failedOnly && !!name) || check.status === "failure" || check.status === "cancelled"),
  );
}

export const readLogs = Effect.fn("GitHubTools.readLogs")(function* (input: typeof LogsInput.Type) {
  const ctx = yield* gitHubContext(false, input);
  const { detail, pr } = yield* readPull(ctx, input);
  const selected = select(detail.checks, input.check);
  if (selected.length > 10)
    return yield* invalid("Select a check by name to read more than ten jobs.");
  if (input.check && !selected.length)
    return yield* invalid("No check has that name on the current head.");
  const checks = yield* Effect.forEach(
    selected,
    (check) =>
      Effect.gen(function* () {
        const name = check.name;
        const job = jobOf(ctx.repo, check);
        if (!job)
          return {
            name,
            url: check.url,
            log: null,
            truncated: false,
            detail: "This check does not have a GitHub Actions job log.",
          };
        const response = yield* rest(ctx.repo, "readCheckLog", `actions/jobs/${job.jobId}/logs`, {
          maxResponseBytes: 4 * 1024 * 1024,
          timeout: "60 seconds",
        });
        const lines = response.body.trimEnd().split(/\r?\n/u);
        const count = input.tailLines ?? 200;
        const tail = lines.slice(-count).join("\n");
        const maxChars = 64_000;
        return {
          name,
          url: check.url,
          log: tail.slice(-maxChars),
          truncated: response.truncated || lines.length > count || tail.length > maxChars,
          detail: response.truncated
            ? "GitHub returned a large log. Showing the tail of its first 4 MiB."
            : null,
        };
      }),
    { concurrency: 3 },
  );
  return { ...pr, checks };
});

const jobInfo = json(
  Schema.Struct({
    id: PositiveInt,
    run_id: PositiveInt,
    head_sha: Schema.String,
    status: Schema.String,
    conclusion: Schema.NullOr(Schema.String),
  }),
);

export const rerun = Effect.fn("GitHubTools.rerun")(function* (input: typeof RetryInput.Type) {
  const ctx = yield* gitHubContext(true, input);
  const { detail, pr } = yield* readPull(ctx, input);
  const head = yield* currentHead(detail);
  const selected = select(detail.checks, input.check, true);
  if (!selected.length || selected.length > 20)
    return yield* invalid("Select one to twenty failed checks on the current head.");
  const jobs = selected.map((check) => ({ name: check.name, job: jobOf(ctx.repo, check) }));
  const supported = jobs.filter((item) => item.job !== null);
  if (!supported.length) return yield* invalid("No selected check is a failed GitHub Actions job.");
  const pin = yield* requestApproval(
    ctx,
    "Rerun these failed GitHub Actions jobs and any dependent jobs? This may consume CI minutes.",
    {
      pullRequest: pr.number,
      head,
      jobs: supported.map((item) => ({
        name: item.name,
        jobId: item.job?.jobId,
        runId: item.job?.runId,
      })),
    },
  );
  return yield* Effect.gen(function* () {
    const checked = yield* readPull(ctx, { number: pr.number, expectedHeadSha: head });
    const failed = select(checked.detail.checks, input.check, true);
    const checks = [];
    const seen = new Set<number>();
    for (const { name, job } of jobs) {
      if (!job) {
        checks.push({
          name,
          rerun: false,
          runId: null,
          url: null,
          detail: "Not a supported GitHub Actions job.",
        });
        continue;
      }
      if (seen.has(job.jobId)) continue;
      seen.add(job.jobId);
      if (!failed.some((check) => jobOf(ctx.repo, check)?.jobId === job.jobId))
        return yield* staleHead();
      const root = `actions/jobs/${job.jobId}`;
      const current = yield* jobInfo(ctx.repo, "readCheckJob", root);
      if (
        current.id !== job.jobId ||
        current.run_id !== job.runId ||
        current.head_sha !== head ||
        current.status !== "completed" ||
        !["failure", "cancelled", "timed_out", "startup_failure"].includes(current.conclusion ?? "")
      ) {
        return yield* invalid("The selected job no longer matches a failed job on this revision.");
      }
      yield* revalidate(ctx);
      const result = yield* rest(ctx.repo, "rerunJob", `${root}/rerun`, { method: "POST" }).pipe(
        Effect.result,
      );
      if (result._tag === "Success") {
        yield* afterWrite(ctx.repo, pr.number);
        const sync = yield* PullRequestSyncReactor;
        yield* sync.reopenChecks(
          ctx.caller.id,
          yield* (yield* SecureRandom.SecureRandom).uuidV4().pipe(Effect.orDie),
          pr,
        );
        yield* sync.requestSync(pr);
      }
      checks.push({
        name,
        runId: job.runId,
        url: job.url,
        rerun: result._tag === "Success",
        detail: result._tag === "Failure" ? result.failure.message : null,
      });
    }
    return { ...pr, checks };
  }).pipe(pin);
});
