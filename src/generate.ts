import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { BaseMessageLike } from "@langchain/core/messages";
import path from "node:path";
import { createChatModel, type ModelOptions } from "./providers.js";
import { inspectExistingBundle } from "./existing-bundle.js";
import { buildGenerationMessages } from "./prompt.js";
import { parseBundlePlan } from "./model-output.js";
import { renderBundle } from "./render.js";
import type { BundlePlan } from "./schema.js";
import { loadSources } from "./sources.js";
import { validateBundle, type ValidationResult } from "./validate.js";

const MODEL_REQUEST_TIMEOUT_MS = 300_000;

export interface GenerateOptions extends ModelOptions {
  request: string;
  outputDirectory: string;
  sources?: string[];
  force?: boolean;
  prune?: boolean;
  includeLog?: boolean;
  modelInstance?: BaseChatModel;
  onProgress?: (event: GenerationProgress) => void;
}

export interface GenerationProgress {
  stage: "inspect" | "sources" | "model" | "repair" | "write" | "validate";
  message: string;
}

export interface GenerateResult {
  mode: "created" | "updated";
  plan: BundlePlan;
  files: string[];
  validation: ValidationResult;
}

export async function generateBundle(options: GenerateOptions): Promise<GenerateResult> {
  options.onProgress?.({ stage: "inspect", message: "Checking the output directory" });
  const existingBundle = await inspectExistingBundle(options.outputDirectory);
  options.onProgress?.({ stage: "sources", message: options.sources?.length ? `Reading ${options.sources.length} source${options.sources.length === 1 ? "" : "s"}` : "Preparing generation context" });
  const context = await loadSources(options.sources ?? []);
  const existingLogPath = existingBundle ? path.join(existingBundle.root, "log.md") : undefined;
  const existingBundleContext = existingBundle ? await loadSources([existingBundle.root], {
    filter: (file) => file !== existingLogPath,
  }) : "";
  const messages = buildGenerationMessages(options.request, context, existingBundleContext, { allowPrune: options.prune });
  const model = options.modelInstance ?? createChatModel(options);
  options.onProgress?.({ stage: "model", message: existingBundle ? "Asking the model to improve the bundle" : "Asking the model to design the bundle" });
  const modelPlan = await invokeForPlan(model, messages, options.onProgress);
  const existingPaths = new Set(existingBundle?.conceptPaths.map((conceptPath) => conceptPath.toLowerCase()) ?? []);
  const plan: BundlePlan = {
    ...modelPlan,
    concepts: modelPlan.concepts.map((concept) => existingPaths.has(concept.path.toLowerCase())
      ? concept
      : { ...concept, status: "draft" }),
  };
  options.onProgress?.({ stage: "write", message: `Writing ${plan.concepts.length} concept${plan.concepts.length === 1 ? "" : "s"}` });
  const rendered = await renderBundle(plan, options.outputDirectory, {
    force: options.force,
    prune: options.prune,
    includeLog: options.includeLog,
    generatedBy: generationActor(options.provider, options.model),
  });
  options.onProgress?.({ stage: "validate", message: "Validating OKF v0.2 conformance" });
  const validation = await validateBundle(options.outputDirectory);
  if (!validation.valid) {
    const errors = validation.issues.filter((issue) => issue.severity === "error");
    throw new Error(`Generated bundle failed validation: ${errors.map((issue) => `${issue.file}: ${issue.message}`).join("; ")}`);
  }
  return { mode: rendered.mode, plan, files: rendered.files, validation };
}

function generationActor(provider: string, model: string): string {
  const version = `${provider}-${model}`.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return `okfgen/${version || "unknown-model"}`;
}

async function invokeForPlan(model: BaseChatModel, messages: BaseMessageLike[], onProgress?: GenerateOptions["onProgress"]): Promise<BundlePlan> {
  const response = await model.invoke(messages, { signal: AbortSignal.timeout(MODEL_REQUEST_TIMEOUT_MS) });
  try {
    return parseBundlePlan(response.content);
  } catch (firstError) {
    onProgress?.({ stage: "repair", message: "Repairing the model response" });
    const truncated = finishReason(response) === "length";
    const repairMessages: BaseMessageLike[] = [
      ...messages,
      { role: "assistant", content: textContent(response.content).slice(0, 50_000) },
      {
        role: "user",
        content: truncated
          ? `Your response was cut off at the provider's output limit. Return a smaller but complete JSON object. Use fewer concepts, keep every body concise, and prioritize the most useful project knowledge. The response must close every string, object, and array. Validation error: ${errorMessage(firstError)}`
          : `Your response was not valid for the required JSON shape. Correct it and return only the complete JSON object. Validation error: ${errorMessage(firstError)}`,
      },
    ];
    const repaired = await model.invoke(repairMessages, { signal: AbortSignal.timeout(MODEL_REQUEST_TIMEOUT_MS) });
    try {
      return parseBundlePlan(repaired.content);
    } catch (repairError) {
      if (finishReason(repaired) === "length") {
        throw new Error("The provider reached its output limit while generating the bundle plan, including the repair attempt. Select fewer source files, narrow the generation request, or choose a model with a larger output limit.", { cause: repairError });
      }
      throw repairError;
    }
  }
}

function finishReason(response: { response_metadata?: Record<string, unknown> }): string | undefined {
  for (const key of ["finish_reason", "stop_reason", "done_reason"]) {
    const reason = response.response_metadata?.[key];
    if (typeof reason === "string") return reason;
  }
  return undefined;
}

function textContent(content: unknown): string {
  if (typeof content === "string") return content;
  return JSON.stringify(content);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
