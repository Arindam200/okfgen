import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { migrateBundle } from "./migrate.js";

describe("OKF bundle migration", () => {
  it("updates only the root version and preserves legacy concept content", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-migrate-"));
    const concept = "---\ntype: Guide\ntimestamp: 2026-07-01T10:00:00Z\n---\n\n# Citations\n\n* https://example.test\n";
    await writeFile(path.join(root, "index.md"), "---\nokf_version: \"0.1\"\n---\n\n# Legacy\n\n# Concepts\n\n* [Guide](guide.md)\n", "utf8");
    await writeFile(path.join(root, "guide.md"), concept, "utf8");

    const preview = await migrateBundle(root, { dryRun: true });
    expect(preview.changed).toBe(true);
    await expect(readFile(path.join(root, "index.md"), "utf8")).resolves.toContain('okf_version: "0.1"');

    const result = await migrateBundle(root);
    expect(result.toVersion).toBe("0.2");
    await expect(readFile(path.join(root, "index.md"), "utf8")).resolves.toContain('okf_version: "0.2"');
    await expect(readFile(path.join(root, "guide.md"), "utf8")).resolves.toBe(concept);
  });

  it("creates a root index for a conformant unversioned bundle", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-migrate-"));
    await writeFile(path.join(root, "guide.md"), "---\ntype: Guide\ntitle: Guide\n---\n\nBody.\n", "utf8");

    const result = await migrateBundle(root);

    expect(result.fromVersion).toBeUndefined();
    await expect(readFile(path.join(root, "index.md"), "utf8")).resolves.toContain("* [Guide](guide.md)");
  });

  it.skipIf(process.platform === "win32")("refuses to overwrite a symlinked root index", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-migrate-"));
    const outside = path.join(await mkdtemp(path.join(os.tmpdir(), "okfgen-outside-")), "index.md");
    await writeFile(outside, "outside\n", "utf8");
    await symlink(outside, path.join(root, "index.md"));
    await writeFile(path.join(root, "guide.md"), "---\ntype: Guide\n---\n\nBody.\n", "utf8");

    await expect(migrateBundle(root)).rejects.toThrow("symbolic link");
    await expect(readFile(outside, "utf8")).resolves.toBe("outside\n");
  });

  it.skipIf(process.platform === "win32")("refuses a symlinked bundle root", async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), "okfgen-migrate-"));
    await writeFile(path.join(outside, "guide.md"), "---\ntype: Guide\n---\n\nBody.\n", "utf8");
    const parent = await mkdtemp(path.join(os.tmpdir(), "okfgen-migrate-"));
    const linkedRoot = path.join(parent, "bundle");
    await symlink(outside, linkedRoot, "dir");

    await expect(migrateBundle(linkedRoot)).rejects.toThrow("bundle root");
  });

  it.skipIf(process.platform === "win32")("refuses a symlinked bundle-root ancestor", async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), "okfgen-migrate-"));
    const bundle = path.join(outside, "bundle");
    await mkdir(bundle);
    await writeFile(path.join(bundle, "guide.md"), "---\ntype: Guide\n---\n\nBody.\n", "utf8");
    const parent = await mkdtemp(path.join(os.tmpdir(), "okfgen-migrate-"));
    const linkedParent = path.join(parent, "linked");
    await symlink(outside, linkedParent, "dir");

    await expect(migrateBundle(path.join(linkedParent, "bundle"))).rejects.toThrow("bundle root");
  });
});
