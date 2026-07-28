import { lstat, mkdir, readdir, rmdir, unlink } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import matter from "gray-matter";
import { parse as parseYaml, stringify } from "yaml";
import { inspectExistingBundle, type ExistingBundle } from "./existing-bundle.js";
import { assertNoSymlinkPathComponents, writeFileAtomically } from "./filesystem-safety.js";
import { OKF_VERSION, type BundlePlan, type Concept } from "./schema.js";
import { VERSION } from "./version.js";

export interface RenderOptions {
  force?: boolean;
  includeLog?: boolean;
  now?: Date;
  prune?: boolean;
  generatedBy?: string;
}

export interface RenderResult {
  mode: "created" | "updated";
  files: string[];
}

export async function renderBundle(
  plan: BundlePlan,
  outputDirectory: string,
  options: RenderOptions = {},
): Promise<RenderResult> {
  const root = path.resolve(outputDirectory);
  await assertNoSymlinkPathComponents(root, "bundle root");
  await assertBundleRootDirectory(root);
  const existingBundle = await inspectExistingBundle(root);
  await assertWritableDestination(root, options.force ?? false, Boolean(existingBundle));
  await mkdir(root, { recursive: true });

  const now = options.now ?? new Date();
  const generatedBy = options.generatedBy ?? `okfgen/${VERSION}`;
  const files: string[] = [];
  const existingMatches = matchExistingConceptPaths(existingBundle, plan);
  const caseRenames = [...existingMatches.entries()]
    .filter(([nextPath, previousPath]) => nextPath !== previousPath);
  const directoryCaseRenames = caseRenames.filter(([nextPath, previousPath]) => (
    path.posix.dirname(nextPath) !== path.posix.dirname(previousPath)
  ));
  if (directoryCaseRenames.length > 0) {
    throw new Error(
      "Case-only directory renames are not safe to apply automatically. "
      + `Rename the directory explicitly before generation: ${directoryCaseRenames
        .map(([next, previous]) => `${previous} -> ${next}`)
        .join(", ")}`,
    );
  }
  if (caseRenames.length > 0 && !options.prune) {
    throw new Error(
      `Case-only concept path changes require --prune: ${caseRenames.map(([next, previous]) => `${previous} -> ${next}`).join(", ")}`,
    );
  }
  const removedAhead = new Set<string>();
  if (existingBundle && options.prune) {
    const topologyConflicts = existingBundle.markdownFiles.filter((previousPath) => {
      if (path.posix.basename(previousPath) === "log.md") return false;
      return plan.concepts.some((concept) => (
        previousPath.startsWith(`${concept.path}/`) || concept.path.startsWith(`${previousPath}/`)
      ));
    });
    await assertTopologyConflictsRemovable(root, topologyConflicts, plan);
    await removeFilesAndEmptyDirectories(root, topologyConflicts);
    for (const previousPath of topologyConflicts) removedAhead.add(previousPath);
  }
  for (const [, previousPath] of caseRenames) {
    if (removedAhead.has(previousPath)) continue;
    await assertNoSymlinkTraversal(root, previousPath, false);
    await unlink(safeDestination(root, previousPath));
    removedAhead.add(previousPath);
  }
  const resolvedConcepts = plan.concepts.map((concept) => {
    const existingPath = existingMatches.get(concept.path);
    const existingContent = existingPath ? existingBundle?.conceptContents[existingPath] : undefined;
    return existingContent ? mergeWithExistingConcept(concept, existingContent) : concept;
  });

  for (const concept of resolvedConcepts) {
    const destination = safeDestination(root, concept.path);
    const existingPath = existingMatches.get(concept.path);
    const existingContent = existingPath ? existingBundle?.conceptContents[existingPath] : undefined;
    const unchanged = existingPath === concept.path
      && existingContent !== undefined
      && changedConceptFields(existingContent, concept).length === 0;
    if (!unchanged) {
      await assertNoSymlinkTraversal(root, concept.path);
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFileAtomically(destination, renderConcept(concept, now, generatedBy, existingContent === undefined), {
        label: "bundle output",
      });
    }
    files.push(concept.path);
  }

  const retainedConcepts = existingBundle && !options.prune
    ? existingBundle.conceptPaths
      .filter((conceptPath) => !resolvedConcepts.some((concept) => concept.path.toLowerCase() === conceptPath.toLowerCase()))
      .map((conceptPath) => conceptForIndex(conceptPath, existingBundle.conceptContents[conceptPath]!))
    : [];
  for (const concept of retainedConcepts) files.push(concept.path);
  const resolvedPlan = { ...plan, concepts: resolvedConcepts };
  const effectivePlan = { ...plan, concepts: [...resolvedConcepts, ...retainedConcepts] };

  for (const [relativePath, content] of buildIndexes(effectivePlan)) {
    const destination = safeDestination(root, relativePath);
    await assertNoSymlinkTraversal(root, relativePath);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFileAtomically(destination, content, { label: "bundle output" });
    files.push(relativePath);
  }

  if (existingBundle && options.prune) {
    await removeStaleGeneratedFiles(root, existingBundle, new Set(files), removedAhead);
  }

  if (options.includeLog !== false) {
    const log = renderLog(resolvedPlan, now, existingBundle, options.prune ?? false);
    await assertNoSymlinkTraversal(root, "log.md");
    await writeFileAtomically(path.join(root, "log.md"), log, { label: "bundle output" });
    files.push("log.md");
  }

  return { mode: existingBundle ? "updated" : "created", files: files.sort() };
}

async function assertTopologyConflictsRemovable(
  root: string,
  topologyConflicts: string[],
  plan: BundlePlan,
): Promise<void> {
  const allowed = new Set(topologyConflicts);
  for (const concept of plan.concepts) {
    if (!topologyConflicts.some((previousPath) => previousPath.startsWith(`${concept.path}/`))) continue;
    const unexpected = (await filesBelow(root, concept.path))
      .filter((relativePath) => !allowed.has(relativePath));
    if (unexpected.length > 0) {
      throw new Error(
        `Cannot replace directory ${concept.path} with a concept because it contains preserved files: ${unexpected.join(", ")}`,
      );
    }
  }
}

async function filesBelow(root: string, relativeDirectory: string): Promise<string[]> {
  const directory = safeDestination(root, relativeDirectory);
  const files: string[] = [];
  const visit = async (absolute: string): Promise<void> => {
    for (const entry of await readdir(absolute, { withFileTypes: true })) {
      const child = path.join(absolute, entry.name);
      const relative = path.relative(root, child).split(path.sep).join("/");
      if (entry.isSymbolicLink()) throw new Error(`Refusing to inspect a symbolic link in topology conflict: ${relative}`);
      if (entry.isDirectory()) await visit(child);
      else files.push(relative);
    }
  };
  await visit(directory);
  return files;
}

function matchExistingConceptPaths(
  existingBundle: ExistingBundle | undefined,
  plan: BundlePlan,
): Map<string, string> {
  if (!existingBundle) return new Map();
  const byNormalized = new Map<string, string>();
  for (const conceptPath of existingBundle.conceptPaths) {
    const normalized = conceptPath.toLowerCase();
    const duplicate = byNormalized.get(normalized);
    if (duplicate && duplicate !== conceptPath) {
      throw new Error(`Existing bundle has case-colliding concept paths: ${duplicate}, ${conceptPath}`);
    }
    byNormalized.set(normalized, conceptPath);
  }
  return new Map(plan.concepts.flatMap((concept) => {
    const match = byNormalized.get(concept.path.toLowerCase());
    return match ? [[concept.path, match] as const] : [];
  }));
}

async function assertBundleRootDirectory(root: string): Promise<void> {
  try {
    const entry = await lstat(root);
    if (!entry.isDirectory()) throw new Error(`Bundle root is not a directory: ${root}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

export function renderConcept(
  concept: Concept,
  now = new Date(),
  generatedBy = `okfgen/${VERSION}`,
  defaultToDraft = true,
): string {
  const metadata = removeReservedMetadata(concept.metadata ?? {});
  const frontmatter = {
    ...metadata,
    type: concept.type,
    ...(concept.title ? { title: concept.title } : {}),
    ...(concept.description ? { description: concept.description } : {}),
    ...(concept.resource ? { resource: concept.resource } : {}),
    ...(concept.tags.length > 0 ? { tags: concept.tags } : {}),
    ...(concept.sources ? { sources: concept.sources } : {}),
    ...(concept.usage_window ? { usage_window: concept.usage_window } : {}),
    generated: { by: generatedBy, at: now.toISOString() },
    ...(concept.verified ? { verified: concept.verified } : {}),
    ...(concept.status ? { status: concept.status } : defaultToDraft ? { status: "draft" } : {}),
    ...(concept.stale_after ? { stale_after: concept.stale_after } : {}),
    ...(concept.runtime ? { runtime: concept.runtime } : {}),
    ...(concept.parameters ? { parameters: concept.parameters } : {}),
    ...(concept.computation ? { computation: concept.computation } : {}),
    ...(concept.executor ? { executor: concept.executor } : {}),
    ...(concept.attester ? { attester: concept.attester } : {}),
  };

  return `---\n${stringify(frontmatter).trimEnd()}\n---\n\n${concept.body.trim()}\n`;
}

function buildIndexes(plan: BundlePlan): Map<string, string> {
  const conceptsByDirectory = new Map<string, Concept[]>();
  const childDirectories = new Map<string, Set<string>>();
  conceptsByDirectory.set("", []);

  for (const concept of plan.concepts) {
    const directory = path.posix.dirname(concept.path) === "." ? "" : path.posix.dirname(concept.path);
    const parts = directory ? directory.split("/") : [];
    conceptsByDirectory.set(directory, [...(conceptsByDirectory.get(directory) ?? []), concept]);

    let parent = "";
    for (const part of parts) {
      const current = parent ? `${parent}/${part}` : part;
      if (!childDirectories.has(parent)) childDirectories.set(parent, new Set());
      childDirectories.get(parent)?.add(current);
      if (!conceptsByDirectory.has(current)) conceptsByDirectory.set(current, []);
      parent = current;
    }
  }

  const indexes = new Map<string, string>();
  for (const directory of conceptsByDirectory.keys()) {
    const sections: string[] = [];
    const children = [...(childDirectories.get(directory) ?? [])].sort();
    if (children.length > 0) {
      sections.push("# Groups\n\n" + children.map((child) => {
        const name = path.posix.basename(child);
        return `* [${linkLabel(humanize(name))}](${name}/) - Concepts grouped under ${inlineText(humanize(name))}.`;
      }).join("\n"));
    }

    const concepts = (conceptsByDirectory.get(directory) ?? []).sort((a, b) => a.path.localeCompare(b.path));
    if (concepts.length > 0) {
      sections.push("# Concepts\n\n" + concepts.map((concept) => {
        const title = concept.title ?? humanize(path.posix.basename(concept.path, ".md"));
        const description = concept.description ? ` - ${inlineText(concept.description)}` : "";
        return `* [${linkLabel(title)}](${encodeURIComponent(path.posix.basename(concept.path))})${description}`;
      }).join("\n"));
    }

    const body = sections.join("\n\n") + "\n";
    if (directory === "") {
      const rootFrontmatter = stringify({ okf_version: OKF_VERSION }).trimEnd();
      indexes.set("index.md", `---\n${rootFrontmatter}\n---\n\n# ${inlineText(plan.title)}\n\n${inlineText(plan.description)}\n\n${body}`);
    } else {
      indexes.set(`${directory}/index.md`, body);
    }
  }
  return indexes;
}

function removeReservedMetadata(metadata: Record<string, unknown>): Record<string, unknown> {
  const result = { ...metadata };
  for (const key of [
    "type", "title", "description", "resource", "tags", "timestamp", "sources", "usage_window",
    "generated", "verified", "status", "stale_after", "runtime", "parameters", "computation",
    "executor", "attester",
  ]) delete result[key];
  return result;
}

function safeDestination(root: string, relativePath: string): string {
  const destination = path.resolve(root, relativePath);
  if (destination !== root && !destination.startsWith(root + path.sep)) {
    throw new Error(`Refusing to write outside the bundle: ${relativePath}`);
  }
  return destination;
}

async function assertWritableDestination(root: string, force: boolean, updating: boolean): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (entries.length > 0 && !force && !updating) {
    throw new Error(`Output directory is not empty and is not a recognized OKF bundle: ${root}. Use --force to add or replace generated files.`);
  }
}

function renderLog(plan: BundlePlan, now: Date, existingBundle: ExistingBundle | undefined, prune: boolean): string {
  const date = now.toISOString().slice(0, 10);
  const timestamp = now.toISOString();
  if (!existingBundle) {
    const created = plan.concepts.map((concept) => `* **Creation**: At ${timestamp}, added ${conceptLink(concept.path)}.`).join("\n");
    return `# Directory Update Log\n\n## ${date}\n${created}\n`;
  }

  const previousPaths = new Set(existingBundle.conceptPaths);
  const nextPaths = new Set(plan.concepts.map((concept) => concept.path));
  const changed = plan.concepts.flatMap((concept) => {
    if (!previousPaths.has(concept.path)) return [];
    const fields = changedConceptFields(existingBundle.conceptContents[concept.path], concept);
    return fields.length > 0 ? [{ path: concept.path, fields }] : [];
  });
  const added = [...nextPaths].filter((conceptPath) => !previousPaths.has(conceptPath));
  const removed = prune ? [...previousPaths].filter((conceptPath) => !nextPaths.has(conceptPath)) : [];
  const entries = [
    ...changed.map((change) => `* **Update**: At ${timestamp}, changed ${conceptLink(change.path)} (${change.fields.join(", ")}).`),
    ...added.map((conceptPath) => `* **Creation**: At ${timestamp}, added ${conceptLink(conceptPath)}.`),
    ...removed.map((conceptPath) => `* **Deprecation**: At ${timestamp}, removed ${conceptLink(conceptPath)}.`),
  ];
  if (entries.length === 0) entries.push(`* **Update**: At ${timestamp}, no concept content changed.`);
  return prependLogEntries(existingBundle.log, date, entries);
}

function prependLogEntries(existingLog: string | undefined, date: string, entries: string[]): string {
  const history = existingLog?.trim() || "# Directory Update Log";
  const heading = `## ${date}`;
  const rootHeading = "# Directory Update Log";
  const body = history.startsWith(rootHeading) ? history.slice(rootHeading.length).trim() : history;
  if (body.startsWith(heading)) {
    return `${rootHeading}\n\n${heading}\n${entries.join("\n")}\n${body.slice(heading.length).trimStart()}\n`;
  }
  return `${rootHeading}\n\n${heading}\n${entries.join("\n")}\n\n${body}\n`;
}

function conceptLink(conceptPath: string): string {
  return `[${conceptPath}](/${conceptPath.split("/").map(encodeURIComponent).join("/")})`;
}

function changedConceptFields(existingContent: string | undefined, concept: Concept): string[] {
  if (!existingContent) return ["content"];
  const existing = matter(existingContent);
  const data = lexicalFrontmatter(existingContent, existing.data);
  const fields: string[] = [];
  if (data.type !== concept.type) fields.push("type");
  if ((data.title ?? undefined) !== (concept.title ?? undefined)) fields.push("title");
  if ((data.description ?? undefined) !== (concept.description ?? undefined)) fields.push("description");
  if ((data.resource ?? undefined) !== (concept.resource ?? undefined)) fields.push("resource");
  if (!isDeepStrictEqual(data.tags ?? [], concept.tags)) fields.push("tags");
  if (existing.content.trim() !== concept.body.trim()) fields.push("body");
  for (const key of [
    "sources", "usage_window", "verified", "status", "stale_after", "runtime", "parameters",
    "computation", "executor", "attester",
  ] as const) {
    const existingValue = data[key] === undefined
      ? undefined
      : preservedConceptValue(key, data[key]);
    if (!isDeepStrictEqual(existingValue, concept[key] ?? undefined)) fields.push(key);
  }
  const existingMetadata = removeReservedMetadata(data);
  if (!isDeepStrictEqual(existingMetadata, concept.metadata ?? {})) fields.push("metadata");
  return fields;
}

function conceptForIndex(conceptPath: string, content: string): Concept {
  const parsed = matter(content);
  const data = lexicalFrontmatter(content, parsed.data);
  return {
    path: conceptPath,
    type: typeof data.type === "string" && data.type.trim() ? data.type : "Concept",
    ...(typeof data.title === "string" && data.title.trim() ? { title: data.title.trim() } : {}),
    ...(typeof data.description === "string" && data.description.trim()
      ? { description: data.description.trim() }
      : {}),
    tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
    body: parsed.content,
  };
}

function mergeWithExistingConcept(concept: Concept, content: string): Concept {
  const parsed = matter(content);
  const data = lexicalFrontmatter(content, parsed.data);
  const merged: Concept = { ...concept };
  for (const key of [
    "title", "description", "resource", "sources", "usage_window", "verified", "status",
    "stale_after", "runtime", "parameters", "computation", "executor", "attester",
  ] as const) {
    if (merged[key] === undefined && data[key] !== undefined) {
      (merged as Record<string, unknown>)[key] = preservedConceptValue(key, data[key]);
    }
  }
  if (merged.tags.length === 0 && Array.isArray(data.tags) && data.tags.length > 0) {
    merged.tags = data.tags.map(String);
  }
  if (!merged.body.trim() && parsed.content.trim()) merged.body = parsed.content;
  const existingMetadata = removeReservedMetadata(data);
  const metadata = {
    ...jsonCompatible(existingMetadata) as Record<string, unknown>,
    ...(concept.metadata ?? {}),
  } as NonNullable<Concept["metadata"]>;
  if (Object.keys(metadata).length > 0) merged.metadata = metadata;
  else delete merged.metadata;
  return merged;
}

function lexicalFrontmatter(content: string, fallback: Record<string, unknown>): Record<string, unknown> {
  const normalized = content.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return fallback;
  const closing = normalized.indexOf("\n---", 4);
  if (closing < 0) return fallback;
  try {
    const value = parseYaml(normalized.slice(4, closing));
    return value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown>
      : fallback;
  } catch {
    return fallback;
  }
}

function preservedConceptValue(key: string, value: unknown): unknown {
  if (key === "stale_after") return dateOnlyValue(value);
  if (key === "usage_window") return usageWindowValue(value);
  if (key === "sources" && Array.isArray(value)) {
    return value.map((source) => {
      if (!source || typeof source !== "object" || Array.isArray(source)) return jsonCompatible(source);
      const normalized = jsonCompatible(source) as Record<string, unknown>;
      const original = source as Record<string, unknown>;
      if (original.last_modified !== undefined) normalized.last_modified = dateOnlyValue(original.last_modified);
      if (original.usage_window !== undefined) normalized.usage_window = usageWindowValue(original.usage_window);
      return normalized;
    });
  }
  return jsonCompatible(value);
}

function usageWindowValue(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return jsonCompatible(value);
  const window = value as Record<string, unknown>;
  return {
    ...jsonCompatible(window) as Record<string, unknown>,
    ...(window.from === undefined ? {} : { from: dateOnlyValue(window.from) }),
    ...(window.to === undefined ? {} : { to: dateOnlyValue(window.to) }),
  };
}

function dateOnlyValue(value: unknown): unknown {
  return value instanceof Date ? value.toISOString().slice(0, 10) : jsonCompatible(value);
}

function jsonCompatible(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(jsonCompatible);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, jsonCompatible(item)]));
  }
  return value;
}

async function removeStaleGeneratedFiles(
  root: string,
  existingBundle: ExistingBundle,
  nextGeneratedFiles: Set<string>,
  removedAhead = new Set<string>(),
): Promise<void> {
  const normalizedNext = new Set([...nextGeneratedFiles].map((relativePath) => relativePath.toLowerCase()));
  const staleFiles = existingBundle.markdownFiles.filter((relativePath) => {
    return path.posix.basename(relativePath) !== "log.md"
      && !normalizedNext.has(relativePath.toLowerCase())
      && !removedAhead.has(relativePath);
  });

  await removeFilesAndEmptyDirectories(root, staleFiles);
}

async function removeFilesAndEmptyDirectories(root: string, relativePaths: string[]): Promise<void> {
  for (const relativePath of relativePaths) {
    await assertNoSymlinkTraversal(root, relativePath, false);
    await unlink(safeDestination(root, relativePath));
  }

  const directories = [...new Set(relativePaths.flatMap((relativePath) => {
    const segments = path.posix.dirname(relativePath).split("/").filter((segment) => segment && segment !== ".");
    return segments.map((_, index) => segments.slice(0, index + 1).join("/"));
  }))]
    .filter((directory) => directory !== ".")
    .sort((a, b) => b.split("/").length - a.split("/").length);
  for (const directory of directories) {
    try {
      await assertNoSymlinkTraversal(root, directory);
      await rmdir(safeDestination(root, directory));
    } catch (error) {
      if (!(["ENOENT", "ENOTEMPTY"] as Array<string | undefined>).includes((error as NodeJS.ErrnoException).code)) throw error;
    }
  }
}

async function assertNoSymlinkTraversal(
  root: string,
  relativePath: string,
  includeLeaf = true,
): Promise<void> {
  const parts = relativePath.split("/").filter(Boolean);
  const count = includeLeaf ? parts.length : Math.max(0, parts.length - 1);
  let current = root;
  for (const part of parts.slice(0, count)) {
    current = path.join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink()) {
        throw new Error(`Refusing to follow a symbolic link inside the bundle: ${relativePath}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }
}

function humanize(value: string): string {
  return value.replace(/[-_]+/g, " ").replace(/\b\w/g, (character) => character.toUpperCase());
}

function inlineText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function linkLabel(value: string): string {
  return inlineText(value).replace(/\\/g, "\\\\").replace(/\[/g, "\\[").replace(/\]/g, "\\]");
}
