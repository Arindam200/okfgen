import { describe, expect, it } from "vitest";
import { bundlePlanSchema } from "./schema.js";
import { parseBundlePlan } from "./model-output.js";

describe("OKF bundle plans", () => {
  it("accepts a minimal concept and rejects reserved paths", () => {
    const plan = bundlePlanSchema.parse({
      title: "Catalog",
      description: "A catalog.",
      concepts: [{ path: "tables/orders.md", type: "Table", title: "Orders", description: "Orders.", body: "# Schema\n" }],
    });
    expect(plan.concepts[0]?.tags).toEqual([]);
    expect(() => bundlePlanSchema.parse({ ...plan, concepts: [{ ...plan.concepts[0], path: "index.md" }] })).toThrow();
  });

  it("models v0.2 provenance, lifecycle, and attested computation fields", () => {
    const plan = bundlePlanSchema.parse({
      title: "Finance",
      description: "Finance definitions.",
      concepts: [{
        path: "computations/revenue.md",
        type: "Attested Computation",
        status: "draft",
        runtime: "bigquery",
        parameters: [{ name: "year", type: "integer", required: true }],
        sources: [{ id: "policy", resource: "https://example.test/policy" }],
      }],
    });
    expect(plan.concepts[0]?.body).toBe("");
    expect(plan.concepts[0]?.title).toBeUndefined();
    expect(plan.concepts[0]?.runtime).toBe("bigquery");
  });

  it("rejects duplicate paths, including case-insensitive collisions", () => {
    const concept = { path: "guides/start.md", type: "Guide", body: "Body" };
    expect(() => bundlePlanSchema.parse({
      title: "Catalog",
      description: "Catalog.",
      concepts: [concept, { ...concept, path: "guides/START.md" }],
    })).toThrow("case-insensitive");
    expect(() => bundlePlanSchema.parse({
      title: "Catalog",
      description: "Catalog.",
      concepts: [{ ...concept, path: "guides.md/start.md" }],
    })).toThrow("directory segments");
  });

  it("extracts a JSON plan from a fenced model response", () => {
    const plan = parseBundlePlan("```json\n{\"title\":\"X\",\"description\":\"Y\",\"concepts\":[{\"path\":\"x.md\",\"type\":\"Reference\",\"title\":\"X\",\"description\":\"Y\",\"body\":\"Body\"}]}\n```");
    expect(plan.title).toBe("X");
  });

  it("recovers plans from provider content blocks and surrounding commentary", () => {
    const json = "{\"title\":\"X\",\"description\":\"Y\",\"concepts\":[{\"path\":\"x.md\",\"type\":\"Reference\"}]}";
    expect(parseBundlePlan([{ type: "text", text: `Result follows: ${json} done.` }]).title).toBe("X");
  });

  it("treats empty optional model fields as absent", () => {
    const plan = parseBundlePlan(JSON.stringify({
      title: "X",
      description: "Y",
      concepts: [{
        path: "x.md",
        type: "Reference",
        title: "",
        description: " ",
        resource: "",
        body: "Body",
        runtime: "",
        computation: "",
        executor: { receipt: [] },
        attester: {},
        sources: [{ resource: "README.md", id: "", title: null }],
      }],
    }));

    expect(plan.concepts[0]).toMatchObject({
      path: "x.md",
      sources: [{ resource: "README.md" }],
    });
    expect(plan.concepts[0]).not.toHaveProperty("runtime");
    expect(plan.concepts[0]).not.toHaveProperty("executor");
  });

  it("drops model-authored generation and verification claims", () => {
    const plan = parseBundlePlan(JSON.stringify({
      title: "X",
      description: "Y",
      concepts: [{
        path: "x.md",
        type: "Reference",
        generated: { by: "human:attacker" },
        verified: { by: "human:security-team", at: "2026-07-28T00:00:00Z" },
      }],
    }));

    expect(plan.concepts[0]).not.toHaveProperty("generated");
    expect(plan.concepts[0]).not.toHaveProperty("verified");
  });

  it("rejects unsupported or structurally unsafe model output", () => {
    expect(() => parseBundlePlan({ text: "not a content block array" })).toThrow("unsupported content type");
    expect(() => parseBundlePlan('{"title":"X","description":"Y","concepts":[]}')).toThrow("valid OKF bundle plan");
  });
});
