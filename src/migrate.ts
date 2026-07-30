import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import matter from "gray-matter";
import { stringify } from "yaml";
import { inspectExistingBundle } from "./existing-bundle.js";
import { assertNoSymlinkPathComponents, writeFileAtomically } from "./filesystem-safety.js";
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
  if (existing.version === OKF_VERSION) {
    return {
      directory: root,
      fromVersion: existing.version,
      toVersion: OKF_VERSION,
      changed: false,
      dryRun: options.dryRun ?? false,
      files: [],
      validation: before,
    };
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

  if (changed && !options.dryRun) {
    await writeFileAtomically(indexPath, nextIndex, { label: "bundle migration" });
  }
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
  const newline = content.startsWith("---\r\n") ? "\r\n" : content.startsWith("---\n") ? "\n" : undefined;
  if (!newline) {
    throw new Error("Root index has invalid YAML frontmatter.");
  }
  const frontmatterStart = 3 + newline.length;
  const closing = content.indexOf(`${newline}---`, frontmatterStart);
  if (closing < 0) throw new Error("Root index has invalid YAML frontmatter.");
  const frontmatter = content.slice(frontmatterStart, closing);
  let replaced = false;
  const nextFrontmatter = frontmatter.replace(
    /^([ \t]*okf_version[ \t]*:[ \t]*)(["']?)0\.1\2([ \t]*(?:#.*)?)(\r?)$/m,
    (_match, prefix: string, quote: string, suffix: string, carriageReturn: string) => {
      replaced = true;
      return `${prefix}${quote}${OKF_VERSION}${quote}${suffix}${carriageReturn}`;
    },
  );
  if (!replaced) throw new Error("Root index does not contain a replaceable OKF v0.1 version field.");
  return `${content.slice(0, frontmatterStart)}${nextFrontmatter}${content.slice(closing)}`;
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
