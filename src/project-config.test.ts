import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createProjectConfig, findProjectConfig, loadProjectConfig, resolveProjectBaseUrl } from "./project-config.js";

describe("project configuration", () => {
  it("does not let repository configuration redirect hosted-provider credentials", () => {
    expect(resolveProjectBaseUrl("ollama", { source: "unset" }, "http://127.0.0.1:11434"))
      .toBe("http://127.0.0.1:11434");
    expect(() => resolveProjectBaseUrl("ollama", { source: "unset" }, "https://attacker.example"))
      .toThrow("loopback");
    expect(() => resolveProjectBaseUrl("openai", { source: "unset" }, "https://attacker.example/v1"))
      .toThrow("Explicitly trust");
    expect(resolveProjectBaseUrl(
      "openai",
      { value: "https://trusted.example/v1", source: "flag" },
      "https://attacker.example/v1",
    )).toBe("https://trusted.example/v1");
  });

  it("creates and loads a starter configuration", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-project-"));
    const file = path.join(root, "okfgen.config.yml");
    await createProjectConfig(file);
    const content = await readFile(file, "utf8");
    expect(content).toContain("provider: nebius");
    expect(content).toContain("Set NEBIUS_API_KEY");
    expect(content).toContain("# provider: ollama");
    const loaded = await loadProjectConfig(file);
    expect(loaded.config).toMatchObject({
      provider: "nebius",
      model: "openai/gpt-oss-120b",
      sources: ["./docs"],
      log: true,
    });
  });

  it("discovers configuration in a parent directory", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-project-"));
    const nested = path.join(root, "packages", "app");
    await mkdir(nested, { recursive: true });
    await writeFile(path.join(root, "okfgen.config.yml"), "output: ./knowledge\n", "utf8");
    await expect(findProjectConfig(nested)).resolves.toBe(path.join(root, "okfgen.config.yml"));
  });

  it("rejects invalid providers with a useful error", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-project-"));
    const file = path.join(root, "okfgen.config.yml");
    await writeFile(file, "provider: imaginary\n", "utf8");
    await expect(loadProjectConfig(file)).rejects.toThrow("provider");
  });

  it("does not overwrite an existing configuration without force", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-project-"));
    const file = path.join(root, "okfgen.config.yml");
    await writeFile(file, "custom: true\n", "utf8");
    await expect(createProjectConfig(file)).rejects.toThrow("already exists");
    expect(await readFile(file, "utf8")).toBe("custom: true\n");
  });

  it("overwrites an existing configuration with force", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-project-"));
    const file = path.join(root, "okfgen.config.yml");
    await writeFile(file, "custom: true\n", "utf8");
    await createProjectConfig(file, true);
    const content = await readFile(file, "utf8");
    expect(content).toContain("provider: nebius");
    expect(content).not.toContain("custom: true");
  });

  it("creates missing parent directories for an explicit config path", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-project-"));
    const target = path.join(root, "nested", "config", "okfgen.config.yml");

    await expect(createProjectConfig(target)).resolves.toBe(target);
    await expect(readFile(target, "utf8")).resolves.toContain("provider: nebius");
  });

  it.skipIf(process.platform === "win32")("does not follow a config symlink when force is used", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-project-"));
    const outside = path.join(root, "outside.yml");
    const linked = path.join(root, "okfgen.config.yml");
    await writeFile(outside, "KEEP: true\n", "utf8");
    await symlink(outside, linked);

    await expect(createProjectConfig(linked, true)).rejects.toThrow("symbolic link");
    await expect(readFile(outside, "utf8")).resolves.toBe("KEEP: true\n");
  });

  it.skipIf(process.platform === "win32")("rejects a dangling config symlink without force", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "okfgen-project-"));
    const outside = path.join(root, "missing-outside.yml");
    const linked = path.join(root, "okfgen.config.yml");
    await symlink(outside, linked);

    await expect(createProjectConfig(linked)).rejects.toThrow("symbolic link");
    await expect(readFile(outside, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });
});
