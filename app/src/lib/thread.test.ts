import { describe, expect, it } from "vitest";
import { toolSummary } from "@/components/Thread";

describe("líneas de herramientas", () => {
  it("resume lo que hizo Alfred en una frase", () => {
    const t = (name: string) => ({ kind: "tool" as const, name, summary: "" });
    expect(toolSummary([t("Read"), t("Read"), t("Grep"), t("Bash")])).toBe("leyó 2 archivos · buscó 1 vez · ejecutó 1 comando");
    expect(toolSummary([t("mcp__x__y")])).toBe("usó 1 herramienta");
  });
});
