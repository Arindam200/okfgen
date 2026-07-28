import { describe, expect, it } from "vitest";
import { resolveMarkdownLinkTarget } from "./link-target.js";

describe("Markdown link resolution", () => {
  it("resolves relative, bundle-absolute, queried, and fragment-only links", () => {
    expect(resolveMarkdownLinkTarget("guides/start.md", "../api.md")).toEqual({
      kind: "resolved",
      path: "api.md",
      hasMarkdownPath: true,
    });
    expect(resolveMarkdownLinkTarget("guides/start.md", "/reference/api.md?version=2#usage")).toEqual({
      kind: "resolved",
      path: "reference/api.md",
      fragment: "usage",
      hasMarkdownPath: true,
    });
    expect(resolveMarkdownLinkTarget("guides/start.md", "#local")).toEqual({
      kind: "resolved",
      path: "guides/start.md",
      fragment: "local",
      hasMarkdownPath: false,
    });
  });

  it("ignores external and protocol-relative URLs and rejects malformed encoding", () => {
    expect(resolveMarkdownLinkTarget("guide.md", "https://example.test/page.md")).toEqual({ kind: "ignored" });
    expect(resolveMarkdownLinkTarget("guide.md", "//example.test/page.md")).toEqual({ kind: "ignored" });
    expect(resolveMarkdownLinkTarget("guide.md", "%E0%A4%A")).toEqual({ kind: "invalid" });
  });

  it("decodes path and fragment components without misreading encoded delimiters", () => {
    expect(resolveMarkdownLinkTarget("guides/start.md", "my%23file.md#section%3Fone")).toEqual({
      kind: "resolved",
      path: "guides/my#file.md",
      fragment: "section?one",
      hasMarkdownPath: true,
    });
    expect(resolveMarkdownLinkTarget("guides/start.md", "my%3Ffile.md?version=2")).toEqual({
      kind: "resolved",
      path: "guides/my?file.md",
      hasMarkdownPath: true,
    });
  });

  it("preserves normalized upward traversal for callers to reject at the bundle boundary", () => {
    expect(resolveMarkdownLinkTarget("guide.md", "../../secrets.md")).toEqual({
      kind: "resolved",
      path: "../../secrets.md",
      hasMarkdownPath: true,
    });
  });
});
