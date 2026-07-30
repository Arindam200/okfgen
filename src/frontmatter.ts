import { parse as parseYaml } from "yaml";

export function lexicalFrontmatter(content: string): Record<string, unknown> | undefined;
export function lexicalFrontmatter(content: string, fallback: Record<string, unknown>): Record<string, unknown>;
export function lexicalFrontmatter(
  content: string,
  fallback?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const normalized = content.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return fallback;
  const closing = normalized.indexOf("\n---", 4);
  if (closing < 0) return fallback;
  try {
    return recordValue(parseYaml(normalized.slice(4, closing))) ?? fallback;
  } catch {
    return fallback;
  }
}

export function recordValue(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

export function temporalValue(value: unknown, dateOnly = false): string {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return dateOnly ? value.toISOString().slice(0, 10) : value.toISOString();
  }
  return typeof value === "string" ? value.trim() : "";
}

export function isActor(value: string): boolean {
  return /^(?:human|process):\S+$/.test(value) || /^[^/\s]+\/\S+$/.test(value);
}

export function isIsoDateTime(value: unknown): boolean {
  const text = temporalValue(value);
  return /^\d{4}-\d{2}-\d{2}T/.test(text)
    && isIsoDate(text.slice(0, 10))
    && !Number.isNaN(Date.parse(text));
}

export function isIsoDate(value: unknown): boolean {
  const text = dateString(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const parsed = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === text;
}

export function dateString(value: unknown): string {
  return value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString().slice(0, 10)
    : typeof value === "string" ? value.trim() : "";
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
