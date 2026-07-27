import { lstat } from "node:fs/promises";
import path from "node:path";

export async function assertNoSymlinkPathComponents(target: string, label: string): Promise<void> {
  const absolute = path.resolve(target);
  const parsed = path.parse(absolute);
  let current = parsed.root;
  for (const segment of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    try {
      const entry = await lstat(current);
      if (entry.isSymbolicLink() && !isAllowedSystemSymlink(current)) {
        throw new Error(`Refusing to use a symbolic link in the ${label} path: ${current}`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
  }
}

function isAllowedSystemSymlink(value: string): boolean {
  return process.platform === "darwin" && ["/etc", "/tmp", "/var"].includes(value);
}
