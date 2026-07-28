import { access, mkdtemp, mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderBundle } from "./render.js";
import type { BundlePlan } from "./schema.js";

describe("OKF bundle rendering", () => {
  it("updates recognized bundles, prunes only when requested, preserves other files, and appends history", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-render-"));
    const initialPlan = plan([
      concept("keep.md", "Original content"),
      concept("retired/archive/old.md", "Old content"),
    ]);
    await expect(renderBundle(initialPlan, root, { now: new Date("2026-07-10T10:00:00Z") }))
      .resolves.toMatchObject({ mode: "created" });
    await writeFile(path.join(root, "notes.txt"), "Do not remove me.\n", "utf8");

    const updatedPlan = plan([
      concept("keep.md", "Improved content"),
      concept("new/added.md", "New content"),
    ]);
    const result = await renderBundle(updatedPlan, root, {
      now: new Date("2026-07-11T10:00:00Z"),
      prune: true,
    });

    expect(result.mode).toBe("updated");
    await expect(readFile(path.join(root, "keep.md"), "utf8")).resolves.toContain("Improved content");
    await expect(readFile(path.join(root, "new/added.md"), "utf8")).resolves.toContain("New content");
    await expect(access(path.join(root, "retired", "archive", "old.md"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(access(path.join(root, "retired"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(path.join(root, "notes.txt"), "utf8")).resolves.toBe("Do not remove me.\n");

    const log = await readFile(path.join(root, "log.md"), "utf8");
    expect(log).toContain("## 2026-07-10");
    expect(log).toContain("**Creation**: At 2026-07-10T10:00:00.000Z, added [keep.md](/keep.md).");
    expect(log).toContain("## 2026-07-11");
    expect(log.indexOf("## 2026-07-11")).toBeLessThan(log.indexOf("## 2026-07-10"));
    expect(log).toContain("**Update**: At 2026-07-11T10:00:00.000Z, changed [keep.md](/keep.md) (body).");
    expect(log).toContain("**Creation**: At 2026-07-11T10:00:00.000Z, added [new/added.md](/new/added.md).");
    expect(log).toContain("**Deprecation**: At 2026-07-11T10:00:00.000Z, removed [retired/archive/old.md](/retired/archive/old.md).");
  });

  it("still protects non-OKF non-empty directories", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-render-"));
    await mkdir(path.join(root, "existing"));
    await writeFile(path.join(root, "existing", "notes.txt"), "personal files", "utf8");

    await expect(renderBundle(plan([concept("new.md", "New content")]), root))
      .rejects.toThrow("is not a recognized OKF bundle");
  });

  it("preserves concepts omitted from an update unless pruning is explicit", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-render-"));
    await renderBundle(plan([
      concept("keep.md", "Keep"),
      concept("omitted.md", "Preserve me"),
    ]), root);

    await renderBundle(plan([concept("keep.md", "Updated")]), root);

    await expect(readFile(path.join(root, "omitted.md"), "utf8")).resolves.toContain("Preserve me");
    await expect(readFile(path.join(root, "index.md"), "utf8")).resolves.toContain("(omitted.md)");
    await expect(readFile(path.join(root, "log.md"), "utf8")).resolves.not.toContain("removed [omitted.md]");
  });

  it("preserves an unchanged concept and its last meaningful timestamp", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-render-"));
    const unchangedPlan = plan([concept("stable.md", "Stable content")]);
    await renderBundle(unchangedPlan, root, { now: new Date("2026-07-10T10:00:00Z") });
    const before = await readFile(path.join(root, "stable.md"), "utf8");
    await expect(readFile(path.join(root, "index.md"), "utf8")).resolves.toContain('okf_version: "0.2"');
    expect(before).toContain("generated:");
    expect(before).toContain("status: draft");
    expect(before).not.toContain("timestamp:");

    await renderBundle(unchangedPlan, root, { now: new Date("2026-07-11T10:00:00Z") });

    await expect(readFile(path.join(root, "stable.md"), "utf8")).resolves.toBe(before);
    await expect(readFile(path.join(root, "log.md"), "utf8")).resolves.toContain("no concept content changed");
  });

  it("preserves date-only metadata when updating unrelated content", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-render-"));
    await writeFile(path.join(root, "guide.md"), `---
type: Guide
status: stable
stale_after: 2026-12-31
usage_window: { from: 2026-07-01, to: 2026-07-28 }
sources:
  - resource: README.md
    last_modified: 2026-07-20
    usage_window: { from: 2026-07-01, to: 2026-07-20 }
review_date: 2026-12-31
---

Old body.
`, "utf8");

    await renderBundle(plan([concept("guide.md", "New body.")]), root);

    const updated = await readFile(path.join(root, "guide.md"), "utf8");
    expect(updated).toContain("stale_after: 2026-12-31");
    expect(updated).toContain("from: 2026-07-01");
    expect(updated).toContain("to: 2026-07-28");
    expect(updated).toContain("last_modified: 2026-07-20");
    expect(updated).toContain("review_date: 2026-12-31");
    expect(updated).not.toContain("T00:00:00.000Z");

    const beforeNoOp = await readFile(path.join(root, "guide.md"), "utf8");
    await renderBundle(plan([concept("guide.md", "New body.")]), root, {
      now: new Date("2026-08-01T00:00:00Z"),
    });
    await expect(readFile(path.join(root, "guide.md"), "utf8")).resolves.toBe(beforeNoOp);
  });

  it("handles case-only concept renames safely when pruning", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-render-"));
    await renderBundle(plan([concept("Guide.md", "Original")]), root);

    await expect(renderBundle(plan([concept("guide.md", "Renamed")]), root))
      .rejects.toThrow("require --prune");
    await renderBundle(plan([concept("guide.md", "Renamed")]), root, { prune: true });

    expect(await readdir(root)).toContain("guide.md");
    expect(await readdir(root)).not.toContain("Guide.md");
    await expect(readFile(path.join(root, "guide.md"), "utf8")).resolves.toContain("Renamed");
  });

  it("removes legacy file-directory conflicts before writing a pruned replacement", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-render-"));
    await mkdir(path.join(root, "guide.md"));
    await writeFile(path.join(root, "guide.md", "legacy.md"), "---\ntype: Guide\n---\n\nLegacy.\n", "utf8");

    await renderBundle(plan([concept("guide.md", "Replacement")]), root, { prune: true });

    await expect(readFile(path.join(root, "guide.md"), "utf8")).resolves.toContain("Replacement");
  });

  it("does not delete concepts when a topology replacement contains preserved files", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-render-"));
    await mkdir(path.join(root, "guide.md"));
    const legacy = path.join(root, "guide.md", "legacy.md");
    await writeFile(legacy, "---\ntype: Guide\n---\n\nLegacy.\n", "utf8");
    await writeFile(path.join(root, "guide.md", "notes.txt"), "Preserve me.\n", "utf8");

    await expect(renderBundle(plan([concept("guide.md", "Replacement")]), root, { prune: true }))
      .rejects.toThrow("preserved files");
    await expect(readFile(legacy, "utf8")).resolves.toContain("Legacy.");
  });

  it("rejects nested case-only directory renames before mutation", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-render-"));
    await renderBundle(plan([concept("Group/Guide.md", "Original")]), root);

    await expect(renderBundle(plan([concept("group/guide.md", "Renamed")]), root, { prune: true }))
      .rejects.toThrow("Case-only directory renames");
    await expect(readFile(path.join(root, "Group", "Guide.md"), "utf8")).resolves.toContain("Original");
  });

  it("escapes generated index labels and collapses multiline summaries", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-render-"));
    await renderBundle({
      title: "Demo\nBundle",
      description: "A multiline\nsummary.",
      concepts: [{
        ...concept("guide.md", "Body"),
        title: "Guide [safe]",
        description: "First line\nsecond line.",
      }],
    }, root);

    const index = await readFile(path.join(root, "index.md"), "utf8");
    expect(index).toContain("# Demo Bundle");
    expect(index).toContain("* [Guide \\[safe\\]](guide.md) - First line second line.");
  });

  it.skipIf(process.platform === "win32")("refuses to write through bundle-internal symlinks", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-render-"));
    const outside = await mkdtemp(path.join(os.tmpdir(), "okfgen-outside-"));
    await symlink(outside, path.join(root, "linked"), "dir");

    await expect(renderBundle(plan([concept("linked/escape.md", "Escape")]), root, { force: true }))
      .rejects.toThrow("symbolic link");
    await expect(access(path.join(outside, "escape.md"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.skipIf(process.platform === "win32")("refuses a symlinked bundle root", async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), "okfgen-outside-"));
    const parent = await mkdtemp(path.join(os.tmpdir(), "okfgen-render-"));
    const linkedRoot = path.join(parent, "bundle");
    await symlink(outside, linkedRoot, "dir");

    await expect(renderBundle(plan([concept("escape.md", "Escape")]), linkedRoot, { force: true }))
      .rejects.toThrow("bundle root");
    await expect(access(path.join(outside, "escape.md"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.skipIf(process.platform === "win32")("refuses a symlinked bundle-root ancestor", async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), "okfgen-outside-"));
    const parent = await mkdtemp(path.join(os.tmpdir(), "okfgen-render-"));
    const linkedParent = path.join(parent, "linked");
    await symlink(outside, linkedParent, "dir");

    await expect(renderBundle(plan([concept("escape.md", "Escape")]), path.join(linkedParent, "bundle")))
      .rejects.toThrow("bundle root");
    await expect(access(path.join(outside, "bundle", "escape.md"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

function plan(concepts: BundlePlan["concepts"]): BundlePlan {
  return { title: "Demo Bundle", description: "A demo bundle.", concepts };
}

function concept(conceptPath: string, body: string): BundlePlan["concepts"][number] {
  return {
    path: conceptPath,
    type: "Guide",
    title: path.posix.basename(conceptPath, ".md"),
    description: `Documentation for ${conceptPath}.`,
    tags: [],
    body,
  };
}
