import { lstat, open, rename, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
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

export async function writeFileAtomically(
  target: string,
  content: string,
  options: { label: string; mode?: number },
): Promise<void> {
  const absolute = path.resolve(target);
  await assertNoSymlinkPathComponents(absolute, options.label);
  const temporary = path.join(
    path.dirname(absolute),
    `.${path.basename(absolute)}.${process.pid}.${randomUUID()}.tmp`,
  );
  let handle;
  try {
    handle = await open(temporary, "wx", options.mode);
    await handle.writeFile(content, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    await assertNoSymlinkPathComponents(path.dirname(absolute), options.label);
    await rename(temporary, absolute);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}

function isAllowedSystemSymlink(value: string): boolean {
  return process.platform === "darwin" && ["/etc", "/tmp", "/var"].includes(value);
}
