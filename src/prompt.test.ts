import { describe, expect, it } from "vitest";
import { buildGenerationMessages } from "./prompt.js";

describe("generation prompts", () => {
  it("instructs the model to improve an existing bundle as a complete replacement", () => {
    const messages = buildGenerationMessages(
      "Refresh the API documentation",
      "The current API schema",
      "===== SOURCE: docs/auth.md =====\nExisting authentication guidance",
    );
    const system = String((messages[0] as { content: string }).content);
    const user = String((messages[1] as { content: string }).content);

    expect(system).toContain("complete improved replacement plan, not a patch or partial list");
    expect(system).toContain("Preserve accurate existing knowledge");
    expect(system).toContain("OKF) v0.2");
    expect(system).toContain("Record provenance in sources");
    expect(system).toContain("[Install guide](/setup/install.md)");
    expect(system).toContain("When the plan contains more than one concept");
    expect(system).toContain("Do not populate generated or verified");
    expect(system).toContain("omitted concepts are preserved");
    expect(system).not.toContain("# Citations when applicable");
    expect(user).toContain("Existing OKF bundle to improve:");
    expect(user).toContain("Existing authentication guidance");
  });

  it("allows omission only when pruning is explicitly enabled", () => {
    const messages = buildGenerationMessages("Remove obsolete guidance", "", "Existing", { allowPrune: true });
    const system = String((messages[0] as { content: string }).content);

    expect(system).toContain("omitted concepts will be deleted because pruning was explicitly enabled");
    expect(system).not.toContain("omitted concepts are preserved by the renderer");
  });
});
