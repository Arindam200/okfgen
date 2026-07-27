import { bundlePlanSchema, type BundlePlan } from "./schema.js";

export function parseBundlePlan(content: unknown): BundlePlan {
  const text = extractText(content).trim();
  const candidates = [text, stripFence(text), extractJsonObject(text)];
  let lastError: unknown;

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      return bundlePlanSchema.parse(normalizeModelPlan(JSON.parse(candidate)));
    } catch (error) {
      lastError = error;
    }
  }

  const reason = lastError instanceof Error ? lastError.message : "No JSON object found";
  throw new Error(`The model did not return a valid OKF bundle plan: ${reason}`);
}

function normalizeModelPlan(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const plan = structuredClone(value) as Record<string, unknown>;
  if (!Array.isArray(plan.concepts)) return plan;

  plan.concepts = plan.concepts.map((rawConcept) => {
    if (!rawConcept || typeof rawConcept !== "object" || Array.isArray(rawConcept)) return rawConcept;
    const concept = rawConcept as Record<string, unknown>;
    for (const key of ["title", "description", "resource", "stale_after", "runtime", "computation"]) {
      if (concept[key] == null || (typeof concept[key] === "string" && !concept[key].trim())) delete concept[key];
    }
    for (const key of ["sources", "usage_window", "generated", "verified", "status", "parameters", "executor", "attester", "metadata"]) {
      if (concept[key] == null) delete concept[key];
    }
    // Generation is not verification. These fields are restored only from an
    // existing on-disk concept by the renderer's trusted merge path.
    delete concept.generated;
    delete concept.verified;
    if (concept.tags == null) delete concept.tags;
    if (concept.body == null) delete concept.body;
    for (const key of ["usage_window", "generated"]) {
      const nested = concept[key];
      if (nested && typeof nested === "object" && !Array.isArray(nested)) {
        const values = Object.values(nested as Record<string, unknown>);
        if (values.some((item) => item == null || (typeof item === "string" && !item.trim()))) delete concept[key];
      }
    }
    for (const key of ["executor", "attester"]) {
      const nested = concept[key];
      if (nested && typeof nested === "object" && !Array.isArray(nested)) {
        const resource = (nested as Record<string, unknown>).resource;
        if (typeof resource !== "string" || !resource.trim()) delete concept[key];
      }
    }
    if (Array.isArray(concept.sources)) {
      concept.sources = concept.sources.map((rawSource) => {
        if (!rawSource || typeof rawSource !== "object" || Array.isArray(rawSource)) return rawSource;
        const source = rawSource as Record<string, unknown>;
        for (const key of ["id", "title", "author", "last_modified"]) {
          if (source[key] == null || (typeof source[key] === "string" && !source[key].trim())) delete source[key];
        }
        if (source.usage_count == null) delete source.usage_count;
        if (source.usage_window == null) delete source.usage_window;
        return source;
      });
    }
    return concept;
  });
  return plan;
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part && typeof part.text === "string") return part.text;
        return "";
      })
      .join("");
  }
  throw new Error("The model returned an unsupported content type");
}

function stripFence(value: string): string {
  return value.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
}

function extractJsonObject(value: string): string {
  const start = value.indexOf("{");
  const end = value.lastIndexOf("}");
  return start >= 0 && end > start ? value.slice(start, end + 1) : "";
}
