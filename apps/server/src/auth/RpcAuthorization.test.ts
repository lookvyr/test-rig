import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthReviewWriteScope,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { RPC_REQUIRED_SCOPES, requiredScopeForRpcMethod } from "./RpcAuthorization.ts";

describe("RPC authorization scopes", () => {
  it("requires operation authority even to query Jira using an environment account", () => {
    for (const method of [
      WS_METHODS.jiraConfiguration,
      WS_METHODS.jiraConfigure,
      WS_METHODS.jiraCatalog,
      WS_METHODS.jiraList,
      WS_METHODS.jiraRead,
      WS_METHODS.jiraOptions,
      WS_METHODS.jiraCreate,
      WS_METHODS.jiraUpdate,
      WS_METHODS.jiraLink,
    ])
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationOperateScope);
  });

  it("requires review authority for GitHub writes", () => {
    for (const method of [
      WS_METHODS.pullRequestSetFilesViewed,
      WS_METHODS.pullRequestRunAction,
      WS_METHODS.pullRequestUpdate,
      WS_METHODS.pullRequestComment,
      WS_METHODS.pullRequestUpdateComment,
      WS_METHODS.pullRequestSubmitReview,
      WS_METHODS.pullRequestReplyToThread,
      WS_METHODS.pullRequestSetThreadResolution,
      WS_METHODS.pullRequestSetReaction,
      WS_METHODS.pullRequestRequestReviewers,
      WS_METHODS.pullRequestSetLabels,
    ])
      expect(requiredScopeForRpcMethod(method)).toBe(AuthReviewWriteScope);
    for (const method of [
      WS_METHODS.pullRequestFilesViewed,
      WS_METHODS.pullRequestActivity,
      WS_METHODS.pullRequestInvalidate,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationOperateScope);
    }
  });
  it("allows refresh notifications with read authority", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.pullRequestSubscribeRefreshes)).toBe(
      AuthOrchestrationReadScope,
    );
  });
  it("declares exactly one scope for every RPC in the server group", () => {
    expect(new Set(Object.keys(RPC_REQUIRED_SCOPES))).toEqual(new Set(WsRpcGroup.requests.keys()));
  });

  it("authorizes background policy reporting and observation deliberately", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.serverReportClientActivity)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.serverReportHostPowerState)).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.serverGetBackgroundPolicy)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.subscribeBackgroundPolicy)).toBe(
      AuthOrchestrationReadScope,
    );
  });

  it("separates schedule observation from mutations and dispatch", () => {
    for (const method of [WS_METHODS.scheduledTasksList, WS_METHODS.scheduledTasksSubscribe]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
    }
    for (const method of [
      WS_METHODS.scheduledTasksUpsert,
      WS_METHODS.scheduledTasksSetEnabled,
      WS_METHODS.scheduledTasksDelete,
      WS_METHODS.scheduledTasksRunNow,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationOperateScope);
    }
  });

  it("allows reading skills while requiring operation authority to change the library", () => {
    for (const method of [
      WS_METHODS.toolsProjectScopesList,
      WS_METHODS.skillLibraryList,
      WS_METHODS.skillLibraryRead,
      WS_METHODS.skillLibraryReadSource,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
    }
    for (const method of [
      WS_METHODS.skillLibraryUpsert,
      WS_METHODS.skillLibraryDelete,
      WS_METHODS.skillLibraryImport,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationOperateScope);
    }
  });

  it("requires mutation authority to cancel setup while allowing read-only observation", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.subscribeWorktreeSetup)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.worktreeSetupCancel)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("allows MCP observation while requiring operation authority for runtime changes", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.mcpRuntimeList)).toBe(AuthOrchestrationReadScope);
    for (const method of [WS_METHODS.mcpRuntimeReconnect, WS_METHODS.mcpRuntimeAuthenticate]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationOperateScope);
    }
  });

  it("requires operation authority to prepare attachment uploads", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.assetsCreateAttachmentUploadUrl)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("rejects unknown RPC method names", () => {
    for (const method of ["server.notRegistered", "toString", "constructor"]) {
      expect(() => requiredScopeForRpcMethod(method)).toThrow(
        `RPC method ${method} has no declared authorization scope.`,
      );
    }
  });

  it("requires Git operation permission to change staging", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.reviewSetFilesStaged)).toBe(
      AuthOrchestrationOperateScope,
    );
  });
});
