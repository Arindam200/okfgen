import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { validateBundle } from "./validate.js";

describe("bundle validation", () => {
  it("accepts a bundle without the optional root index", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-validate-"));
    await writeFile(path.join(root, "guide.md"), "---\ntype: Guide\n---\n\nBody.\n", "utf8");
    const result = await validateBundle(root);
    expect(result.valid).toBe(true);
  });

  it("reports links to missing heading anchors", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-validate-"));
    await writeFile(path.join(root, "index.md"), "---\nokf_version: \"0.1\"\n---\n\n# Demo\n\n* [Guide](guide.md#missing) - Guide.\n", "utf8");
    await writeFile(path.join(root, "guide.md"), "---\ntype: Guide\n---\n\n# Present\n", "utf8");
    const result = await validateBundle(root);
    expect(result.issues).toContainEqual(expect.objectContaining({ message: "Broken heading anchor: guide.md#missing" }));
  });

  it("accepts OKF v0.2 trust and provenance metadata", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-validate-"));
    await writeFile(path.join(root, "index.md"), "---\nokf_version: \"0.2\"\n---\n\n# Demo\n\n# Concepts\n\n* [Guide](guide.md) - Guide.\n", "utf8");
    await writeFile(path.join(root, "guide.md"), `---
type: Guide
generated: { by: okfgen/test-model, at: 2026-07-28T10:00:00Z }
verified: { by: human:reviewer, at: 2026-07-28T11:00:00Z }
status: stable
stale_after: 2026-12-31
sources:
  - { id: docs, resource: https://example.test/docs, usage_count: 5 }
usage_window: { from: 2026-07-01, to: 2026-07-28 }
---

Supported by the documentation.[^docs]

[^docs]: Documentation
`, "utf8");
    const result = await validateBundle(root);
    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it("warns without rejecting malformed optional v0.2 families", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-validate-"));
    await writeFile(path.join(root, "calc.md"), `---
type: Attested Computation
generated: { at: yesterday }
status: current
stale_after: 2026-02-31
sources:
  - { id: policy, usage_count: -1 }
---

# Computation

\`\`\`sql
select 1
\`\`\`

Claim.[^missing]
`, "utf8");
    const result = await validateBundle(root);
    expect(result.valid).toBe(true);
    expect(result.issues.map((issue) => issue.message)).toEqual(expect.arrayContaining([
      expect.stringContaining("generated.by"),
      expect.stringContaining("status must be"),
      expect.stringContaining("stale_after"),
      expect.stringContaining("sources[0].resource"),
      expect.stringContaining("Attested Computation should declare"),
      expect.stringContaining("no matching sources[].id"),
    ]));
  });

  it("requires log date groups to be newest first", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-validate-"));
    await writeFile(path.join(root, "log.md"), "# Directory Update Log\n\n## 2026-07-10\n* **Creation**: Created.\n\n## 2026-07-11\n* **Update**: Updated.\n", "utf8");
    const result = await validateBundle(root);
    expect(result.valid).toBe(false);
    expect(result.issues).toContainEqual(expect.objectContaining({ message: "Log date groups must be ordered newest first." }));
  });

  it("rejects impossible log calendar dates", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-validate-"));
    await writeFile(path.join(root, "log.md"), "# Directory Update Log\n\n## 2026-02-30\n* **Creation**: Created.\n", "utf8");

    const result = await validateBundle(root);

    expect(result.valid).toBe(false);
    expect(result.issues).toContainEqual(expect.objectContaining({
      message: "Log date heading must use YYYY-MM-DD: 2026-02-30",
    }));
  });

  it("rejects frontmatter and content before the log title", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-validate-"));
    await writeFile(path.join(root, "log.md"), "---\nowner: docs\n---\n# Directory Update Log\n\n## 2026-07-28\n* Updated.\n", "utf8");

    const result = await validateBundle(root);

    expect(result.valid).toBe(false);
    expect(result.issues.map((issue) => issue.message)).toEqual(expect.arrayContaining([
      "log.md must not contain YAML frontmatter.",
      "Log must begin with a title heading.",
    ]));
  });

  it("checks attested computation contracts without making soft guidance fatal", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-validate-"));
    await writeFile(path.join(root, "computation.md"), `---
type: Attested Computation
runtime: bigquery
parameters:
  - { name: year, type: integer, required: true }
  - { name: year, type: integer, required: false }
executor:
  resource: references/run.md
  receipt: [job_id, 42]
attester: {}
computation: references/query.sql
---

# Computation

\`\`\`sql
select 1
\`\`\`
`, "utf8");

    const result = await validateBundle(root);

    expect(result.valid).toBe(true);
    expect(result.issues.map((issue) => issue.message)).toEqual(expect.arrayContaining([
      "Duplicate computation parameter: year",
      "executor.receipt must be a list of non-empty field names.",
      "attester must contain a non-empty resource.",
      "Attested Computation must use either computation or an inline # Computation block, not both.",
    ]));
  });

  it("allows historical log links to concepts removed by an explicit prune", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-validate-"));
    await writeFile(path.join(root, "log.md"), "# Directory Update Log\n\n## 2026-07-28\n* **Deprecation**: Removed [old.md](/old.md).\n", "utf8");

    const result = await validateBundle(root);

    expect(result.valid).toBe(true);
    expect(result.issues).toEqual([]);
  });
});
