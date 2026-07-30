import path from "node:path";

export type MarkdownLinkTarget =
  | { kind: "ignored" }
  | { kind: "invalid" }
  | { kind: "resolved"; path: string; fragment?: string; hasMarkdownPath: boolean };

export function resolveMarkdownLinkTarget(from: string, rawTarget: string): MarkdownLinkTarget {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(rawTarget)) return { kind: "ignored" };

  const hashIndex = rawTarget.indexOf("#");
  const pathWithQuery = hashIndex < 0 ? rawTarget : rawTarget.slice(0, hashIndex);
  const rawFragment = hashIndex < 0 ? undefined : rawTarget.slice(hashIndex + 1);
  const queryIndex = pathWithQuery.indexOf("?");
  const encodedPath = queryIndex < 0 ? pathWithQuery : pathWithQuery.slice(0, queryIndex);
  let rawPath: string;
  let fragment: string | undefined;
  try {
    rawPath = decodeURIComponent(encodedPath);
    fragment = rawFragment === undefined ? undefined : decodeURIComponent(rawFragment);
  } catch {
    return { kind: "invalid" };
  }

  if (rawPath.endsWith("/") || (rawPath && !rawPath.endsWith(".md"))) return { kind: "ignored" };

  const target = !rawPath
    ? from
    : rawPath.startsWith("/")
      ? path.posix.normalize(rawPath.slice(1))
      : path.posix.normalize(path.posix.join(path.posix.dirname(from), rawPath));

  return { kind: "resolved", path: target, fragment, hasMarkdownPath: rawPath.endsWith(".md") };
}
