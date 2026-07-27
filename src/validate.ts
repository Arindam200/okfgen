import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import matter from "gray-matter";
import { parse as parseYaml } from "yaml";
import { resolveMarkdownLinkTarget } from "./link-target.js";
import { LEGACY_OKF_VERSION, OKF_VERSION } from "./schema.js";

export interface ValidationIssue {
  severity: "error" | "warning";
  file: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  filesChecked: number;
  issues: ValidationIssue[];
}

export async function validateBundle(directory: string): Promise<ValidationResult> {
  const root = path.resolve(directory);
  const files = await findMarkdownFiles(root);
  const fileSet = new Set(files.map((file) => toPosix(path.relative(root, file))));
  const issues: ValidationIssue[] = [];
  const anchorsByFile = new Map<string, Set<string>>();
  const contentByFile = new Map<string, string>();

  for (const file of files) {
    const relative = toPosix(path.relative(root, file));
    const content = await readFile(file, "utf8");
    contentByFile.set(relative, content);
    anchorsByFile.set(relative, headingAnchors(content));
  }

  for (const file of files) {
    const relative = toPosix(path.relative(root, file));
    const name = path.basename(file);
    const content = contentByFile.get(relative)!;
    if (name === "index.md") validateIndex(relative, content, issues);
    else if (name === "log.md") validateLog(relative, content, issues);
    else validateConcept(relative, content, issues);
    validateLinks(relative, content, fileSet, anchorsByFile, issues);
  }

  return {
    valid: !issues.some((issue) => issue.severity === "error"),
    filesChecked: files.length,
    issues,
  };
}

function validateConcept(file: string, content: string, issues: ValidationIssue[]): void {
  if (!content.startsWith("---\n") && !content.startsWith("---\r\n")) {
    issues.push({ severity: "error", file, message: "Concept must begin with YAML frontmatter." });
    return;
  }
  try {
    const parsed = matter(content);
    if (typeof parsed.data.type !== "string" || !parsed.data.type.trim()) {
      issues.push({ severity: "error", file, message: "Frontmatter must contain a non-empty type field." });
    }
    const lexicalData = parseYaml(frontmatterSource(content));
    validateOptionalFamilies(file, isRecord(lexicalData) ? lexicalData : parsed.data, parsed.content, issues);
  } catch (error) {
    issues.push({ severity: "error", file, message: `Frontmatter is not parseable YAML: ${errorMessage(error)}` });
  }
}

function frontmatterSource(content: string): string {
  const normalized = content.replace(/\r\n/g, "\n");
  const closing = normalized.indexOf("\n---", 4);
  return closing >= 0 ? normalized.slice(4, closing) : "";
}

function validateIndex(file: string, content: string, issues: ValidationIssue[]): void {
  let body = content;
  if (content.startsWith("---")) {
    if (file !== "index.md") {
      issues.push({ severity: "error", file, message: "Only the bundle-root index.md may contain frontmatter." });
    }
    try {
      const parsed = matter(content);
      body = parsed.content;
      if (
        file === "index.md"
        && parsed.data.okf_version !== undefined
        && ![LEGACY_OKF_VERSION, OKF_VERSION].includes(String(parsed.data.okf_version))
      ) {
        issues.push({ severity: "warning", file, message: `Declared OKF version ${String(parsed.data.okf_version)} is not supported by this validator.` });
      }
    } catch (error) {
      issues.push({ severity: "error", file, message: `Index frontmatter is not parseable YAML: ${errorMessage(error)}` });
      return;
    }
  }
  if (!/^#\s+\S/m.test(body)) {
    issues.push({ severity: "error", file, message: "Index must contain at least one section heading." });
  }
  if (!/^\s*[*-]\s+\[[^\]]+\]\([^)]+\)(?:\s+-\s+.+)?\s*$/m.test(body)) {
    issues.push({ severity: "warning", file, message: "Index has no linked list entries with descriptions." });
  }
}

function validateOptionalFamilies(
  file: string,
  data: Record<string, unknown>,
  body: string,
  issues: ValidationIssue[],
): void {
  if (data.generated !== undefined) {
    if (!isRecord(data.generated)) {
      warn(file, "generated must be a mapping with by and optional at fields.", issues);
    } else {
      validateActorEvent(file, "generated", data.generated, issues, false);
    }
  }

  if (data.verified !== undefined) {
    const events = Array.isArray(data.verified) ? data.verified : [data.verified];
    if (events.length === 0) warn(file, "verified must contain at least one verification event.", issues);
    for (const [index, event] of events.entries()) {
      if (!isRecord(event)) warn(file, `verified[${index}] must be a mapping with by and at fields.`, issues);
      else validateActorEvent(file, `verified[${index}]`, event, issues, true);
    }
  }

  if (data.status !== undefined && !["draft", "stable", "deprecated"].includes(String(data.status))) {
    warn(file, "status must be draft, stable, or deprecated.", issues);
  }
  if (data.stale_after !== undefined && !isIsoDate(data.stale_after)) {
    warn(file, "stale_after must use a real YYYY-MM-DD date.", issues);
  }

  const sharedWindowValid = data.usage_window === undefined
    ? false
    : validateUsageWindow(file, "usage_window", data.usage_window, issues);
  const sourceIds = new Set<string>();
  if (data.sources !== undefined) {
    if (!Array.isArray(data.sources)) {
      warn(file, "sources must be a list.", issues);
    } else {
      for (const [index, source] of data.sources.entries()) {
        if (!isRecord(source)) {
          warn(file, `sources[${index}] must be a mapping.`, issues);
          continue;
        }
        if (typeof source.resource !== "string" || !source.resource.trim()) {
          warn(file, `sources[${index}].resource is required.`, issues);
        }
        if (source.id !== undefined) {
          const id = String(source.id).trim();
          if (!id) warn(file, `sources[${index}].id must not be empty.`, issues);
          else if (sourceIds.has(id)) warn(file, `Duplicate source id: ${id}`, issues);
          else sourceIds.add(id);
        }
        if (source.last_modified !== undefined && !isIsoDate(source.last_modified)) {
          warn(file, `sources[${index}].last_modified must use a real YYYY-MM-DD date.`, issues);
        }
        const ownWindowValid = source.usage_window === undefined
          ? false
          : validateUsageWindow(file, `sources[${index}].usage_window`, source.usage_window, issues);
        if (
          source.usage_count !== undefined
          && (typeof source.usage_count !== "number" || !Number.isInteger(source.usage_count) || source.usage_count < 0)
        ) {
          warn(file, `sources[${index}].usage_count must be a non-negative integer.`, issues);
        } else if (source.usage_count !== undefined && !sharedWindowValid && !ownWindowValid) {
          warn(file, `sources[${index}].usage_count should be framed by a usage_window.`, issues);
        }
      }
    }
  }

  const citedIds = new Set([...body.matchAll(/\[\^([^\]]+)\]/g)].map((match) => match[1] ?? ""));
  for (const citedId of citedIds) {
    if (citedId && !sourceIds.has(citedId)) {
      warn(file, `Footnote [^${citedId}] has no matching sources[].id.`, issues);
    }
  }

  if (data.type === "Attested Computation") {
    validateAttestedComputation(file, data, body, issues);
  }
}

function validateAttestedComputation(
  file: string,
  data: Record<string, unknown>,
  body: string,
  issues: ValidationIssue[],
): void {
  if (typeof data.runtime !== "string" || !data.runtime.trim()) {
    warn(file, "Attested Computation should declare a non-empty runtime.", issues);
  }

  const inline = hasInlineComputation(body);
  if (data.computation !== undefined && (typeof data.computation !== "string" || !data.computation.trim())) {
    warn(file, "computation must be a non-empty path or URI.", issues);
  }
  if (data.computation !== undefined && inline) {
    warn(file, "Attested Computation must use either computation or an inline # Computation block, not both.", issues);
  } else if (data.computation === undefined && !inline) {
    warn(file, "Attested Computation should provide computation or an inline # Computation code block.", issues);
  }

  if (data.parameters !== undefined) {
    if (!Array.isArray(data.parameters)) {
      warn(file, "parameters must be a list.", issues);
    } else {
      const names = new Set<string>();
      for (const [index, parameter] of data.parameters.entries()) {
        if (
          !isRecord(parameter)
          || typeof parameter.name !== "string"
          || !parameter.name.trim()
          || typeof parameter.type !== "string"
          || !parameter.type.trim()
          || typeof parameter.required !== "boolean"
        ) {
          warn(file, `parameters[${index}] must contain name, type, and boolean required fields.`, issues);
          continue;
        }
        if (names.has(parameter.name)) warn(file, `Duplicate computation parameter: ${parameter.name}`, issues);
        names.add(parameter.name);
      }
    }
  }

  if (data.executor !== undefined) {
    if (!isRecord(data.executor) || typeof data.executor.resource !== "string" || !data.executor.resource.trim()) {
      warn(file, "executor must contain a non-empty resource.", issues);
    } else if (
      data.executor.receipt !== undefined
      && (!Array.isArray(data.executor.receipt) || data.executor.receipt.some((field) => typeof field !== "string" || !field.trim()))
    ) {
      warn(file, "executor.receipt must be a list of non-empty field names.", issues);
    }
  }

  if (
    data.attester !== undefined
    && (!isRecord(data.attester) || typeof data.attester.resource !== "string" || !data.attester.resource.trim())
  ) {
    warn(file, "attester must contain a non-empty resource.", issues);
  }
}

function validateActorEvent(
  file: string,
  label: string,
  event: Record<string, unknown>,
  issues: ValidationIssue[],
  requireAt: boolean,
): void {
  if (typeof event.by !== "string" || !isActor(event.by)) {
    warn(file, `${label}.by must use producer/version, human:<id>, or process:<id>.`, issues);
  }
  if (event.at === undefined) {
    if (requireAt) warn(file, `${label}.at is required.`, issues);
  } else if (!isIsoDateTime(event.at)) {
    warn(file, `${label}.at must be an ISO 8601 datetime.`, issues);
  }
}

function validateUsageWindow(
  file: string,
  label: string,
  value: unknown,
  issues: ValidationIssue[],
): boolean {
  if (!isRecord(value) || !isIsoDate(value.from) || !isIsoDate(value.to)) {
    warn(file, `${label} must contain real YYYY-MM-DD from and to dates.`, issues);
    return false;
  }
  if (dateString(value.from) > dateString(value.to)) {
    warn(file, `${label}.from must not be after ${label}.to.`, issues);
    return false;
  }
  return true;
}

function hasInlineComputation(body: string): boolean {
  const heading = /^#\s+Computation\s*$/m.exec(body);
  if (!heading || heading.index === undefined) return false;
  const remainder = body.slice(heading.index + heading[0].length);
  const nextHeading = remainder.search(/^#\s+\S/m);
  const section = nextHeading >= 0 ? remainder.slice(0, nextHeading) : remainder;
  return /```[\s\S]*?```/.test(section) || /(?:^|\n)(?: {4}|\t)\S/.test(section);
}

function isActor(value: string): boolean {
  return /^(?:human|process):\S+$/.test(value) || /^[^/\s]+\/\S+$/.test(value);
}

function isIsoDateTime(value: unknown): boolean {
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  const text = dateString(value);
  return /^\d{4}-\d{2}-\d{2}T/.test(text)
    && isIsoDate(text.slice(0, 10))
    && !Number.isNaN(Date.parse(text));
}

function isIsoDate(value: unknown): boolean {
  const text = dateString(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const parsed = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text;
}

function dateString(value: unknown): string {
  return value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString().slice(0, 10)
    : typeof value === "string" ? value.trim() : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function warn(file: string, message: string, issues: ValidationIssue[]): void {
  issues.push({ severity: "warning", file, message });
}

function validateLog(file: string, content: string, issues: ValidationIssue[]): void {
  if (content.startsWith("---")) {
    issues.push({ severity: "error", file, message: "log.md must not contain YAML frontmatter." });
  }
  if (!/^#\s+\S/.test(content)) {
    issues.push({ severity: "error", file, message: "Log must begin with a title heading." });
  }
  const dateHeadings = [...content.matchAll(/^##\s+(.+)\s*$/gm)].map((match) => match[1]?.trim() ?? "");
  if (dateHeadings.length === 0) {
    issues.push({ severity: "error", file, message: "Log must contain at least one date heading." });
  }
  for (const date of dateHeadings) {
    if (!isIsoDate(date)) {
      issues.push({ severity: "error", file, message: `Log date heading must use YYYY-MM-DD: ${date}` });
    }
  }
  const validDates = dateHeadings.filter(isIsoDate);
  for (let index = 1; index < validDates.length; index += 1) {
    if (validDates[index]! > validDates[index - 1]!) {
      issues.push({ severity: "error", file, message: "Log date groups must be ordered newest first." });
      break;
    }
  }
}

function validateLinks(file: string, content: string, files: Set<string>, anchorsByFile: Map<string, Set<string>>, issues: ValidationIssue[]): void {
  const historicalLog = path.posix.basename(file) === "log.md";
  for (const match of content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    const rawTarget = match[1]?.trim();
    if (!rawTarget) continue;
    const resolved = resolveMarkdownLinkTarget(file, rawTarget);
    if (resolved.kind === "invalid") {
      issues.push({ severity: "warning", file, message: `Link target is not valid URL encoding: ${rawTarget}` });
      continue;
    }
    if (resolved.kind === "ignored") continue;
    if (resolved.hasMarkdownPath && !files.has(resolved.path)) {
      if (!historicalLog) issues.push({ severity: "warning", file, message: `Broken concept link: ${rawTarget}` });
    } else if (resolved.fragment && !anchorsByFile.get(resolved.path)?.has(slugify(resolved.fragment))) {
      if (!historicalLog) issues.push({ severity: "warning", file, message: `Broken heading anchor: ${rawTarget}` });
    }
  }
}

function headingAnchors(content: string): Set<string> {
  const anchors = new Set<string>();
  const counts = new Map<string, number>();
  for (const match of content.matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = slugify(match[1] ?? "");
    const count = counts.get(base) ?? 0;
    anchors.add(count === 0 ? base : `${base}-${count}`);
    counts.set(base, count + 1);
  }
  return anchors;
}

function slugify(value: string): string {
  return value.trim().toLocaleLowerCase().replace(/<[^>]+>/g, "").replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s+/g, "-");
}

async function findMarkdownFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await findMarkdownFiles(absolute));
    else if (entry.isFile() && entry.name.endsWith(".md")) files.push(absolute);
  }
  return files.sort();
}

function toPosix(value: string): string {
  return value.split(path.sep).join("/");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
