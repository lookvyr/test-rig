import { expect, it } from "vite-plus/test";
import { renderToStaticMarkup } from "react-dom/server";
import { SidebarCardRows } from "./SidebarCardRows";

const render = (keep: boolean) =>
  renderToStaticMarkup(
    <SidebarCardRows
      layout={{
        top: ["title:wrap", "spacer", "projectIcon"],
        middle: ["branch:wide", "time"],
        bottom: ["terminals"],
        hidden: ["projectName", "diff", "pullRequest", "subagents", "agents", "environment"],
        ...(keep ? { keep: ["middle", "bottom"] } : {}),
      }}
      items={{
        title: "Review",
        projectIcon: "Icon",
        projectName: "Hidden",
        time: "5m",
        branch: "feature",
        terminals: null,
        diff: "+21",
        agents: null,
        pullRequest: null,
        subagents: null,
        environment: null,
      }}
      draft="Draft"
      controls="Actions"
    />,
  );
it("reorders visible items and preserves draft and action controls", () => {
  const view = render(false);
  expect(view).toMatch(/Draft.*Review.*Icon.*Actions.*feature.*5m/);
  expect(view).not.toContain("Hidden");
  expect(view).not.toContain("+21");
  expect(view).not.toContain('data-sidebar-card-line="bottom"');
  expect(render(true)).toContain('data-sidebar-card-line="bottom"');
});
