import { describe, expect, it } from "vite-plus/test";
import { parseWorkflowRunHref } from "./workflowRunLinks.ts";

describe("workflow links in messages", () => {
  it("opens a local route in the environment named by the message", () => {
    expect(parseWorkflowRunHref("/workflows?env=laptop&run=review%2F42#part")).toEqual({
      environmentId: "laptop",
      runId: "review/42",
    });
  });

  it.each([
    "/workflows?run=review",
    "/workflows?env=laptop&run=%20",
    "/workflows?env=&run=review",
    "https://example.com/workflows?env=laptop&run=review",
    "/unrelated?env=laptop&run=review",
  ])("leaves an incomplete or unrelated URL alone (%s)", (href) => {
    expect(parseWorkflowRunHref(href)).toBeNull();
  });
});
