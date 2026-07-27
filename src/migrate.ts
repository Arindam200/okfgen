import { lstat, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import matter from "gray-matter";
import { stringify } from "yaml";
import { inspectExistingBundle } from "./existing-bundle.js";
import { assertNoSymlinkPathComponents } from "./filesystem-safety.js";
import { OKF_VERSION } from "./schema.js";
import { validateBundle, type ValidationResult } from "./validate.js";

export interface MigrationResult {
  directory: string;
  fromVersion?: string;
  toVersion: typeof OKF_VERSION;
  changed: boolean;
  dryRun: boolean;
  files: string[];
  validation: ValidationResult;
}

export async function migrateBundle(
  directory: string,
  options: { dryRun?: boolean } = {},
): Promise<MigrationResult> {
  const root = path.resolve(directory);
  await assertNoSymlinkPathComponents(root, "bundle root");
  await assertRootDirectory(root);
  const existing = await inspectExistingBundle(root);
  if (!existing) throw new Error(`Directory is not a recognized OKF v0.1 or v0.2 bundle: ${root}`);

  const before = await validateBundle(root);
  if (!before.valid) {
    const errors = before.issues.filter((issue) => issue.severity === "error");
    throw new Error(`Cannot migrate an invalid bundle: ${errors.map((issue) => `${issue.file}: ${issue.message}`).join("; ")}`);
  }

  const indexPath = path.join(root, "index.md");
  await assertSafeIndex(indexPath);
  const nextIndex = existing.markdownFiles.includes("index.md")
    ? migrateExistingIndex(await readFile(indexPath, "utf8"))
    : synthesizeRootIndex(root, existing.conceptPaths, existing.conceptContents);
  const currentIndex = existing.markdownFiles.includes("index.md")
    ? await readFile(indexPath, "utf8")
    : undefined;
  const changed = currentIndex !== nextIndex;

  if (changed && !options.dryRun) await writeFile(indexPath, nextIndex, "utf8");
  const validation = options.dryRun ? before : await validateBundle(root);
  return {
    directory: root,
    ...(existing.version === undefined ? {} : { fromVersion: existing.version }),
    toVersion: OKF_VERSION,
    changed,
    dryRun: options.dryRun ?? false,
    files: changed ? ["index.md"] : [],
    validation,
  };
}

async function assertRootDirectory(root: string): Promise<void> {
  const entry = await lstat(root);
  if (!entry.isDirectory()) throw new Error(`Bundle root is not a directory: ${root}`);
}

async function assertSafeIndex(indexPath: string): Promise<void> {
  try {
    const entry = await lstat(indexPath);
    if (entry.isSymbolicLink()) {
      throw new Error(`Refusing to migrate through a symbolic link: ${indexPath}`);
    }
    if (!entry.isFile()) throw new Error(`Root index is not a regular file: ${indexPath}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

function migrateExistingIndex(content: string): string {
  const parsed = matter(content);
  const frontmatter = { ...parsed.data, okf_version: OKF_VERSION };
  return `---\n${stringify(frontmatter).trimEnd()}\n---\n${parsed.content.startsWith("\n") ? "" : "\n"}${parsed.content}`;
}

function synthesizeRootIndex(
  root: string,
  conceptPaths: string[],
  contents: Record<string, string>,
): string {
  const entries = conceptPaths.map((conceptPath) => {
    const parsed = matter(contents[conceptPath]!);
    const title = stringValue(parsed.data.title) || humanize(path.posix.basename(conceptPath, ".md"));
    const description = stringValue(parsed.data.description);
    return `* [${title}](${conceptPath})${description ? ` - ${description}` : ""}`;
  });
  return [
    "---",
    stringify({ okf_version: OKF_VERSION }).trimEnd(),
    "---",
    "",
    `# ${humanize(path.basename(root))}`,
    "",
    "# Concepts",
    "",
    ...entries,
    "",
  ].join("\n");
}

function stringValue(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function humanize(value: string): string {
  return value.replace(/[-_]+/g, " ").replace(/\b\w/g, (character) => character.toUpperCase());
}
