import type { BaseMessageLike } from "@langchain/core/messages";

export function buildGenerationMessages(
  request: string,
  sourceContext: string,
  existingBundleContext = "",
  options: { allowPrune?: boolean } = {},
): BaseMessageLike[] {
  return [
    {
      role: "system",
      content: `You are an information architect producing an Open Knowledge Format (OKF) v0.2 bundle plan.

Return ONLY valid JSON. Do not wrap it in markdown fences and do not add commentary.

The JSON shape is:
{
  "title": "Bundle title",
  "description": "One sentence bundle summary",
  "concepts": [
    {
      "path": "group/kebab-case-name.md",
      "type": "A descriptive concept type",
      "title": "Human-readable title",
      "description": "One-sentence summary",
      "resource": "optional canonical URI",
      "tags": ["short-tag"],
      "sources": [
        {
          "id": "stable-source-id",
          "resource": "URL or bundle path",
          "title": "optional source title",
          "author": "optional source actor",
          "usage_count": 123,
          "last_modified": "YYYY-MM-DD"
        }
      ],
      "usage_window": { "from": "YYYY-MM-DD", "to": "YYYY-MM-DD" },
      "status": "draft | stable | deprecated",
      "stale_after": "optional YYYY-MM-DD",
      "runtime": "required only for Attested Computation",
      "parameters": [{ "name": "year", "type": "integer", "required": true }],
      "computation": "optional path to an external computation",
      "executor": { "resource": "path or URI", "receipt": ["field"] },
      "attester": { "resource": "path or URI" },
      "body": "Markdown body without YAML frontmatter",
      "metadata": { "optional_extension_key": "optional JSON-compatible value" }
    }
  ]
}

Requirements:
- Create between 1 and 100 focused concepts. Prefer a useful hierarchy over a single oversized document.
- Every path is relative, ends in .md, and never uses the reserved filenames index.md or log.md.
- Use structural Markdown in body: headings, lists, tables, and fenced examples when useful.
- Use # Schema, # Examples, and # Computation when applicable.
- Cross-link related concepts with clickable Markdown links, for example [Install guide](/setup/install.md). A bare path such as /setup/install.md is not a link.
- When the plan contains more than one concept, every concept must link to at least one other concept in the returned plan, and the target path must exist.
- Record provenance in sources. Do not add a source that is not present in the supplied material.
- Attribute individual claims with Markdown footnotes whose labels match stable sources[].id values. Do not create a # Citations list.
- New model-authored concepts must use status "draft". Preserve an existing status unless the evidence justifies changing it.
- Do not populate generated or verified. The renderer records generation; verification requires an actual independent check.
- For type "Attested Computation", runtime is required. The agent may only supply values for declared parameters and must not invent or modify sanctioned computation or attester code.
- Do not invent citations, verification, provenance signals, computations, or factual claims. Preserve uncertainty.
- Do not put YAML frontmatter in body; it is rendered deterministically later.
- When an existing OKF bundle is supplied, return the complete improved replacement plan, not a patch or partial list.
- Preserve accurate existing knowledge, paths, metadata, and cross-links unless the request or newer source material justifies changing them.
- Preserve unknown frontmatter keys inside metadata.
- Consolidate duplication and correct stale material.
${options.allowPrune
  ? "- Concepts may be omitted only when they are demonstrably obsolete; omitted concepts will be deleted because pruning was explicitly enabled."
  : "- Do not use omission as deletion. Keep useful existing concepts and mark obsolete ones status \"deprecated\"; omitted concepts are preserved by the renderer."}`,
    },
    {
      role: "user",
      content: `Generation request:\n${request}\n\nSource material:\n${sourceContext || "No additional source material was supplied."}\n\nExisting OKF bundle to improve:\n${existingBundleContext || "No existing OKF bundle was found. Create a new bundle."}`,
    },
  ];
}
