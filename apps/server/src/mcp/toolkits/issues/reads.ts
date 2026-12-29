import * as Effect from "effect/Effect";
import { assertUnattendedCaller } from "../../threadAccess.ts";
import { gitHubContext } from "../github/client.ts";
import { listRepositoryIssues, readRepositoryIssue, targetNumber } from "./github.ts";
import type { ListInput, TargetInput } from "./tools.ts";

export const listIssues = Effect.fn("GitHubIssues.list")(function* (input: typeof ListInput.Type) {
  const { repo } = yield* gitHubContext(false, input);
  const page = yield* listRepositoryIssues(repo, input);
  return {
    ...page,
    issues: page.issues.map(({ createdAt: _createdAt, closedAt: _closedAt, ...issue }) => issue),
  };
});

export const readIssue = Effect.fn("GitHubIssues.read")(function* (input: typeof TargetInput.Type) {
  const { repo, caller } = yield* gitHubContext(false, input);
  const number = yield* targetNumber(repo, input);
  const issue = yield* readRepositoryIssue(repo, number);
  const writable =
    caller.activeRunId !== null &&
    (yield* Effect.result(assertUnattendedCaller(caller, "Issue writes")))._tag === "Success";
  return { ...issue, writable };
});
