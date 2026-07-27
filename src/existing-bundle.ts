import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import matter from "gray-matter";
import { LEGACY_OKF_VERSION, OKF_VERSION } from "./schema.js";

export interface ExistingBundle {
  root: string;
  version?: string;
  markdownFiles: string[];
  conceptPaths: string[];
  conceptContents: Record<string, string>;
  log?: string;
}

export async function inspectExistingBundle(directory: string): Promise<ExistingBundle | undefined> {
  const root = path.resolve(directory);
  try {
    const markdownFiles = await findMarkdownFiles(root);
    if (markdownFiles.length === 0) return undefined;
    const relativeFiles = markdownFiles.map((file) => toPosix(path.relative(root, file)));

    let version: string | undefined;
    if (relativeFiles.includes("index.md")) {
      const parsed = matter(await readFile(path.join(root, "index.md"), "utf8"));
      if (parsed.data.okf_version !== undefined) {
        version = String(parsed.data.okf_version);
        if (![LEGACY_OKF_VERSION, OKF_VERSION].includes(version)) return undefined;
      }
    }

    const conceptPaths = relativeFiles.filter((file) => !["index.md", "log.md"].includes(path.posix.basename(file)));
    if (conceptPaths.length === 0) return undefined;
    const conceptContents = Object.fromEntries(await Promise.all(conceptPaths.map(async (file) => {
      return [file, await readFile(path.join(root, file), "utf8")] as const;
    })));
    for (const content of Object.values(conceptContents)) {
      try {
        const parsed = matter(content);
        if (typeof parsed.data.type !== "string" || !parsed.data.type.trim()) return undefined;
      } catch {
        return undefined;
      }
    }
    const logPath = path.join(root, "log.md");
    const log = relativeFiles.includes("log.md") ? await readFile(logPath, "utf8") : undefined;
    return {
      root,
      ...(version === undefined ? {} : { version }),
      markdownFiles: relativeFiles,
      conceptPaths,
      conceptContents,
      ...(log === undefined ? {} : { log }),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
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
