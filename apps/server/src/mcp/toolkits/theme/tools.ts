import {
  EnvironmentThemeFile,
  EnvironmentThemeId,
  OrchestratorMcpFailure,
  SidebarRowLayout,
  ThemeAppearanceMode,
  ThemeChange,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagement.ThreadManagementService,
    Settings.ServerSettingsService,
    Environment.ServerEnvironment,
    ThreadCommandExecutor.ThreadCommandExecutor,
    SecureRandom.SecureRandom,
  ],
};
const read = Tool.make("t3_theme_read", {
  ...shared,
  description:
    "Read Test Rig's environment theme, sidebar cards and palette guide before using t3_theme_set. Include a published themeId to retrieve its colors. Local theme selections may differ.",
  parameters: Schema.Struct({ themeId: Schema.optionalKey(EnvironmentThemeId) }),
  success: Schema.Struct({
    current: Schema.String,
    appearance: ThemeAppearanceMode,
    sidebarRowLayout: SidebarRowLayout,
    builtIn: Schema.Array(Schema.String),
    published: Schema.Array(
      Schema.Struct({
        id: EnvironmentThemeId,
        name: Schema.String,
        hasCss: Schema.Boolean,
        hasBackground: Schema.Boolean,
      }),
    ),
    theme: Schema.optionalKey(EnvironmentThemeFile),
    guide: Schema.String,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const set = Tool.make("t3_theme_set", {
  ...shared,
  description:
    "Change Test Rig's appearance only when the user asks. Set appearance, choose a built-in or published themeId, publish a color palette with themeId and theme, or arrange sidebar cards. Read t3_theme_read for supported roles, rows and filters. Requires a live Auto or Full access thread outside Plan mode.",
  parameters: ThemeChange,
  success: Schema.Struct({
    themeId: Schema.optionalKey(EnvironmentThemeId),
    appearance: Schema.optionalKey(ThemeAppearanceMode),
    published: Schema.Boolean,
  }),
})
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true);

export const ThemeToolkit = Toolkit.make(read, set);
