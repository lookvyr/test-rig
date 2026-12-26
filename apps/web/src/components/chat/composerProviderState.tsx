import {
  type ModelSelection,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderOptionSelection,
  type ScopedThreadRef,
  type ServerProviderModel,
} from "@t3tools/contracts";
import {
  buildProviderOptionSelectionsFromDescriptors,
  getProviderOptionCurrentValue,
  getProviderOptionDescriptors,
  isClaudeUltrathinkPrompt,
} from "@t3tools/shared/model";
import type { ComponentProps, ReactNode } from "react";

import type { DraftId } from "../../composerDraftStore";
import { getProviderModelCapabilities } from "../../providerModels";
import {
  getReasoningTraitStep,
  shouldRenderTraitsControls,
  TraitsMenuContent,
  TraitsPicker,
} from "./TraitsPicker";

export type ComposerProviderStateInput = {
  provider: ProviderDriverKind;
  model: string;
  models: ReadonlyArray<ServerProviderModel>;
  promptInjectionState?: ComposerPromptInjectionState;
  workspaceModelsPending?: boolean;
  modelOptions: ReadonlyArray<ProviderOptionSelection> | null | undefined;
};

export type ComposerPromptInjectionState = "none" | "ultrathink";

export type ComposerProviderState = {
  provider: ProviderDriverKind;
  promptEffort: string | null;
  modelOptionsForDispatch: ReadonlyArray<ProviderOptionSelection> | undefined;
  composerFrameClassName?: string;
  composerSurfaceClassName?: string;
  modelPickerIconClassName?: string;
};

export type ComposerTraitsInput = ComponentProps<typeof TraitsMenuContent>;

type TraitsRenderInput = {
  provider: ProviderDriverKind;
  instanceId?: ProviderInstanceId;
  threadRef?: ScopedThreadRef;
  draftId?: DraftId;
  model: string;
  models: ReadonlyArray<ServerProviderModel>;
  modelOptions: ReadonlyArray<ProviderOptionSelection> | undefined;
  reportedModelSelection?: ModelSelection | null | undefined;
  prompt: string;
  onPromptChange: (prompt: string) => void;
};

export function getComposerPromptInjectionState(prompt: string): ComposerPromptInjectionState {
  return isClaudeUltrathinkPrompt(prompt) ? "ultrathink" : "none";
}

export function getComposerProviderState(input: ComposerProviderStateInput): ComposerProviderState {
  const { provider, model, models, modelOptions, promptInjectionState = "none" } = input;
  const caps = getProviderModelCapabilities(models, model, provider);
  const descriptors = getProviderOptionDescriptors({ caps, selections: modelOptions });
  const primarySelectDescriptor = descriptors.find(
    (descriptor): descriptor is Extract<(typeof descriptors)[number], { type: "select" }> =>
      descriptor.type === "select",
  );
  const primaryValue = getProviderOptionCurrentValue(primarySelectDescriptor ?? null);
  const promptEffort = typeof primaryValue === "string" ? primaryValue : null;
  const ultrathinkActive =
    (primarySelectDescriptor?.promptInjectedValues?.length ?? 0) > 0 &&
    promptInjectionState === "ultrathink";

  let modelOptionsForDispatch: ComposerProviderState["modelOptionsForDispatch"] =
    buildProviderOptionSelectionsFromDescriptors(descriptors);
  if (provider === "githubCopilot") {
    // Agent discovery is workspace-specific and can finish after the account's model probe.
    const savedAgent = modelOptions?.find((option) => option.id === "agent");
    if (models.length === 0) modelOptionsForDispatch = modelOptions ?? undefined;
    else if (
      input.workspaceModelsPending &&
      savedAgent &&
      !descriptors.some((option) => option.id === "agent")
    )
      modelOptionsForDispatch = [...(modelOptionsForDispatch ?? []), savedAgent];
  }
  return {
    provider,
    promptEffort,
    modelOptionsForDispatch,
    ...(ultrathinkActive
      ? {
          composerFrameClassName: "ultrathink-frame",
          composerSurfaceClassName: "shadow-[0_0_0_1px_rgba(255,255,255,0.07)_inset]",
          modelPickerIconClassName: "ultrathink-chroma",
        }
      : {}),
  };
}

/**
 * `cursor` is an expanded caret in `prompt`; the result's `cursor` keeps it on
 * the same character when the Ultrathink prefix is added or removed.
 */
export function getComposerReasoningStep(input: {
  provider: ProviderDriverKind;
  instanceId: ProviderInstanceId;
  model: string;
  models: ReadonlyArray<ServerProviderModel>;
  modelOptions: ReadonlyArray<ProviderOptionSelection> | null | undefined;
  reportedModelSelection?: ModelSelection | null | undefined;
  prompt: string;
  cursor: number;
  direction: 1 | -1;
}): {
  prompt: string;
  cursor: number;
  modelOptions?: ReadonlyArray<ProviderOptionSelection>;
} | null {
  const { prompt, cursor } = input;
  const step = getReasoningTraitStep({
    provider: input.provider,
    instanceId: input.instanceId,
    model: input.model,
    models: input.models,
    modelOptions: input.modelOptions ?? undefined,
    reportedModelSelection: input.reportedModelSelection,
    prompt,
    direction: input.direction,
  });
  if (!step) return null;
  const modelOptions = "modelOptions" in step ? { modelOptions: step.modelOptions } : {};
  if (step.prompt === prompt) return { prompt, cursor, ...modelOptions };
  // Adding the prefix also trims the prompt, so the kept text starts right after the prefix.
  const keptStart = "modelOptions" in step ? 0 : step.prompt.length - prompt.trim().length;
  const offset =
    "modelOptions" in step
      ? step.prompt.length - prompt.length
      : keptStart - (prompt.length - prompt.trimStart().length);
  return {
    prompt: step.prompt,
    cursor: Math.min(step.prompt.length, Math.max(keptStart, cursor + offset)),
    ...modelOptions,
  };
}

/** The traits props for the composer's model, or null when there is nothing to set or persist. */
export function resolveComposerTraitsInput(input: TraitsRenderInput): ComposerTraitsInput | null {
  const {
    provider,
    instanceId,
    threadRef,
    draftId,
    model,
    models,
    modelOptions,
    reportedModelSelection,
    prompt,
    onPromptChange,
  } = input;
  if (threadRef === undefined && draftId === undefined) return null;
  if (!shouldRenderTraitsControls({ provider, models, model, modelOptions, prompt })) return null;
  return {
    provider,
    ...(instanceId ? { instanceId } : {}),
    models,
    ...(threadRef ? { threadRef } : {}),
    ...(draftId ? { draftId } : {}),
    model,
    modelOptions,
    reportedModelSelection,
    prompt,
    onPromptChange,
  };
}

function renderTraitsControl(
  Component: typeof TraitsMenuContent | typeof TraitsPicker,
  input: TraitsRenderInput,
): ReactNode {
  const {
    provider,
    instanceId,
    threadRef,
    draftId,
    model,
    models,
    modelOptions,
    reportedModelSelection,
    prompt,
    onPromptChange,
  } = input;
  const hasTarget = threadRef !== undefined || draftId !== undefined;
  if (
    !hasTarget ||
    !shouldRenderTraitsControls({ provider, models, model, modelOptions, prompt })
  ) {
    return null;
  }
  return (
    <Component
      provider={provider}
      {...(instanceId ? { instanceId } : {})}
      models={models}
      {...(threadRef ? { threadRef } : {})}
      {...(draftId ? { draftId } : {})}
      model={model}
      modelOptions={modelOptions}
      reportedModelSelection={reportedModelSelection}
      prompt={prompt}
      onPromptChange={onPromptChange}
    />
  );
}

export function renderProviderTraitsMenuContent(input: TraitsRenderInput): ReactNode {
  return renderTraitsControl(TraitsMenuContent, input);
}

export function renderProviderTraitsPicker(input: TraitsRenderInput): ReactNode {
  return renderTraitsControl(TraitsPicker, input);
}
