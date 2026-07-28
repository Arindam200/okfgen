import { access, mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { inspectExistingBundle } from "./existing-bundle.js";
import { renderBundle } from "./render.js";
import type { BundlePlan } from "./schema.js";
import { validateBundle } from "./validate.js";
import { buildViewerData } from "./viewer.js";

describe("large bundle stress behavior", () => {
  it("renders, updates, indexes, validates, graphs, preserves, and prunes 100 concepts", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-stress-"));
    const initial = stressPlan(100, "initial");

    const created = await renderBundle(initial, root, { includeLog: true });
    const expectedGeneratedFiles = 100 + 21 + 1;
    expect(created.files).toHaveLength(expectedGeneratedFiles);

    const validation = await validateBundle(root);
    expect(validation.valid).toBe(true);
    expect(validation.issues).toEqual([]);

    const viewer = await buildViewerData(root);
    expect(viewer.concepts).toHaveLength(100);
    expect(viewer.edges).toHaveLength(100);

    const partialUpdate = stressPlan(50, "updated");
    const preserved = await renderBundle(partialUpdate, root);
    expect(preserved.files).toHaveLength(expectedGeneratedFiles);
    await expect(access(path.join(root, conceptPath(99)))).resolves.toBeUndefined();
    await expect(inspectExistingBundle(root)).resolves.toMatchObject({ conceptPaths: expect.arrayContaining([conceptPath(99)]) });

    await renderBundle(partialUpdate, root, { prune: true });
    await expect(access(path.join(root, conceptPath(99)))).rejects.toMatchObject({ code: "ENOENT" });
    const pruned = await inspectExistingBundle(root);
    expect(pruned?.conceptPaths).toHaveLength(50);
    expect((await validateBundle(root)).valid).toBe(true);
  }, 30_000);
});

function stressPlan(count: number, revision: string): BundlePlan {
  return {
    title: "Stress Bundle",
    description: "A maximum-size generated bundle used to exercise the complete rendering pipeline.",
    concepts: Array.from({ length: count }, (_, index) => {
      const next = (index + 1) % count;
      return {
        path: conceptPath(index),
        type: index % 10 === 0 ? "Attested Computation" : "Reference",
        title: `Concept ${index}`,
        description: `Stress concept ${index} for the ${revision} revision.`,
        tags: ["stress", `group-${index % 10}`],
        status: "draft" as const,
        ...(index % 10 === 0 ? {
          runtime: "python",
          parameters: [{ name: "value", type: "integer", required: true }],
        } : {}),
        body: `${index % 10 === 0 ? "# Computation\n\n```python\nreturn value\n```\n\n" : "# Details\n\n"}`
          + `${Array.from({ length: 45 }, (_, word) => `${revision}-${index}-${word}`).join(" ")}\n\n`
          + `Continue to [the next concept](/${conceptPath(next)}).`,
      };
    }),
  };
}

function conceptPath(index: number): string {
  return `group-${index % 10}/nested/concept-${index}.md`;
}
