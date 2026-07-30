import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { generateBundle } from "./generate.js";
import { renderBundle } from "./render.js";
import type { BundlePlan } from "./schema.js";

describe("bundle generation", () => {
  it("provides an existing bundle to the model and returns update mode", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-generate-"));
    const existingPlan = bundlePlan("Existing guidance");
    await renderBundle(existingPlan, root, { now: new Date("2026-07-10T10:00:00Z") });

    const updatedPlan = bundlePlan("Improved guidance");
    const invoke = vi.fn(async (_messages: unknown) => ({ content: JSON.stringify(updatedPlan) }));
    const progress = vi.fn();
    const result = await generateBundle({
      provider: "ollama",
      model: "test-model",
      modelInstance: { invoke } as unknown as BaseChatModel,
      request: "Improve what is already here",
      outputDirectory: root,
      onProgress: progress,
    });

    expect(result.mode).toBe("updated");
    expect(progress.mock.calls.map(([event]) => event.stage)).toEqual(["inspect", "sources", "model", "write", "validate"]);
    const messages = invoke.mock.calls[0]?.[0] as Array<{ content: string }> | undefined;
    expect(messages?.[1]?.content).toContain("Existing guidance");
    expect(messages?.[1]?.content).not.toContain("Directory Update Log");
    const updated = await readFile(path.join(root, "guide.md"), "utf8");
    expect(updated).toContain("Improved guidance");
    expect(updated).toContain("by: okfgen/ollama-test-model");
    expect(updated).toContain("status: draft");
    await expect(readFile(path.join(root, "log.md"), "utf8")).resolves.toContain("changed [guide.md](/guide.md) (body)");
  });

  it("reports and repairs an invalid first model response", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-generate-"));
    const repairedPlan = bundlePlan("Repaired guidance");
    const invoke = vi.fn()
      .mockResolvedValueOnce({ content: "not json" })
      .mockResolvedValueOnce({ content: JSON.stringify(repairedPlan) });
    const progress = vi.fn();
    const result = await generateBundle({
      provider: "ollama",
      model: "test-model",
      modelInstance: { invoke } as unknown as BaseChatModel,
      request: "Create guidance",
      outputDirectory: root,
      onProgress: progress,
    });

    expect(result.mode).toBe("created");
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(progress.mock.calls.map(([event]) => event.stage)).toContain("repair");
  });

  it("forces new model-authored concepts to draft status", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-generate-"));
    const plan = bundlePlan("Unreviewed guidance");
    plan.concepts[0]!.status = "stable";
    const invoke = vi.fn(async () => ({ content: JSON.stringify(plan) }));

    const result = await generateBundle({
      provider: "ollama",
      model: "test-model",
      modelInstance: { invoke } as unknown as BaseChatModel,
      request: "Create guidance",
      outputDirectory: root,
    });

    expect(result.plan.concepts[0]?.status).toBe("draft");
    await expect(readFile(path.join(root, "guide.md"), "utf8")).resolves.toContain("status: draft");
  });

  it("asks for a smaller complete plan when the first response hits the output limit", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-generate-"));
    const repairedPlan = bundlePlan("Concise guidance");
    const invoke = vi.fn()
      .mockResolvedValueOnce({
        content: '{"title":"Large","description":"Large plan","concepts":[',
        response_metadata: { finish_reason: "length" },
      })
      .mockResolvedValueOnce({ content: JSON.stringify(repairedPlan), response_metadata: { finish_reason: "stop" } });

    await generateBundle({
      provider: "ollama",
      model: "test-model",
      modelInstance: { invoke } as unknown as BaseChatModel,
      request: "Create guidance",
      outputDirectory: root,
    });

    const repairMessages = invoke.mock.calls[1]?.[0] as Array<{ content: string }> | undefined;
    expect(repairMessages?.at(-1)?.content).toContain("cut off at the provider's output limit");
    expect(repairMessages?.at(-1)?.content).toContain("fewer concepts");
  });

  it("reports an actionable error when the repaired response is also truncated", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-generate-"));
    const invoke = vi.fn().mockResolvedValue({
      content: '{"title":"Large","description":"Large plan","concepts":[',
      response_metadata: { finish_reason: "length" },
    });

    await expect(generateBundle({
      provider: "ollama",
      model: "test-model",
      modelInstance: { invoke } as unknown as BaseChatModel,
      request: "Create guidance",
      outputDirectory: root,
    })).rejects.toThrow("output limit");
  });

  it("recognizes provider-specific truncation metadata", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-generate-"));
    const repairedPlan = bundlePlan("Concise guidance");
    const invoke = vi.fn()
      .mockResolvedValueOnce({
        content: '{"title":"Large","description":"Large plan","concepts":[',
        response_metadata: { done_reason: "length" },
      })
      .mockResolvedValueOnce({ content: JSON.stringify(repairedPlan) });

    await generateBundle({
      provider: "ollama",
      model: "test-model",
      modelInstance: { invoke } as unknown as BaseChatModel,
      request: "Create guidance",
      outputDirectory: root,
    });

    const repairMessages = invoke.mock.calls[1]?.[0] as Array<{ content: string }> | undefined;
    expect(repairMessages?.at(-1)?.content).toContain("cut off at the provider's output limit");
  });
});

function bundlePlan(body: string): BundlePlan {
  return {
    title: "Demo Bundle",
    description: "A demo bundle.",
    concepts: [{
      path: "guide.md",
      type: "Guide",
      title: "Guide",
      description: "Guidance.",
      tags: [],
      body,
    }],
  };
}
