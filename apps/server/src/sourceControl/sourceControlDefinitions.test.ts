import { expect, it } from "@effect/vitest";

import { changeRequestsClosedBy, isChangeRequestCloseCommand } from "./sourceControlDefinitions.ts";

it.each([
  ["gh pr merge 19 --squash", [19]],
  ['/bin/zsh -lc "gh pr merge 19"', [19]],
  ["gh pr close https://github.com/o/r/pull/19 && gh pr merge 20", [19, 20]],
  ["/bin/zsh -lc 'gh pr merge 19' > 'merge.log'", [19]],
  ["gh pr merge --squash --subject=2026 42", [42]],
  ['gh pr merge --squash --subject="2026" 42', [42]],
  ['gh pr merge --squash --subject "2026" 42', [42]],
  ["gh pr merge --body=https://github.com/o/r/pull/20 19", [19]],
  ["gh stack merge", "any"],
  ["gh pr merge --squash", "any"],
  [`/bin/zsh -lc "gh pr merge --squash --body \\"Closes #19 because it's done\\""`, "any"],
  [`/bin/bash -lc "gh pr merge --squash --body \\"Closes #19 it's done"'!"'`, "any"],
  [`/bin/bash -lc "gh pr merge --body \\"Fix for \\"19 42"`, [42]],
  [`/bin/zsh -lc "gh pr merge --subject \\"Revert \\\\\\"#19 fix\\\\\\": don't panic\\" 42"`, [42]],
] as const)("%s closes %j", (command, expected) => {
  expect(isChangeRequestCloseCommand(command)).toBe(true);
  const closed = changeRequestsClosedBy(command);
  expect(closed === "any" ? closed : [...closed]).toEqual(expected);
});

it.each(["glab mr merge 19", "gh pr view 19", "gh pr create"])(
  "ignores %s when checking for a GitHub merge or close",
  (input) => expect(isChangeRequestCloseCommand(input)).toBe(false),
);
