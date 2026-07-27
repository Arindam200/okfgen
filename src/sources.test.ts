import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { loadSources } from "./sources.js";

describe("source loading", () => {
  it("loads supported files deterministically and ignores hidden, dependency, and binary files", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-sources-"));
    await mkdir(path.join(root, "nested"), { recursive: true });
    await mkdir(path.join(root, ".hidden"), { recursive: true });
    await mkdir(path.join(root, "node_modules"), { recursive: true });
    await writeFile(path.join(root, "z.md"), "Z", "utf8");
    await writeFile(path.join(root, "nested", "a.ts"), "A", "utf8");
    await writeFile(path.join(root, ".hidden", "secret.md"), "SECRET", "utf8");
    await writeFile(path.join(root, "node_modules", "package.md"), "DEPENDENCY", "utf8");
    await writeFile(path.join(root, "image.png"), "BINARY", "utf8");

    const result = await loadSources([root]);

    expect(result).toContain("A");
    expect(result).toContain("Z");
    expect(result.indexOf("nested/a.ts")).toBeLessThan(result.indexOf("z.md"));
    expect(result).not.toContain("SECRET");
    expect(result).not.toContain("DEPENDENCY");
    expect(result).not.toContain("BINARY");
  });

  it("enforces byte limits for local and remote multibyte content", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-sources-"));
    const file = path.join(root, "unicode.md");
    await writeFile(file, "🙂🙂", "utf8");
    await expect(loadSources([file], { maxBytes: 7 })).rejects.toThrow("byte limit");

    const fetchImpl = vi.fn(async () => new Response("🙂🙂", {
      status: 200,
      headers: { "content-type": "text/plain" },
    }));
    await expect(loadSources(["https://example.test/large"], {
      maxBytes: 7,
      fetchImpl: fetchImpl as typeof fetch,
    })).rejects.toThrow("remaining input limit");
  });

  it("checks remote status and content-length before reading the response", async () => {
    const tooLarge = vi.fn(async () => new Response("not read", {
      status: 200,
      headers: { "content-length": "1000" },
    }));
    await expect(loadSources(["https://example.test/large"], {
      maxBytes: 10,
      fetchImpl: tooLarge as typeof fetch,
    })).rejects.toThrow("remaining input limit");

    const failed = vi.fn(async () => new Response("failure", { status: 503 }));
    await expect(loadSources(["https://example.test/down"], {
      fetchImpl: failed as typeof fetch,
    })).rejects.toThrow("HTTP 503");
  });
});
