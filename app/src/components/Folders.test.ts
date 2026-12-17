import { describe, expect, it } from "vitest";
import { ruleLabel } from "./Folders";

describe("reglas «permitir siempre» en palabras de la persona", () => {
  it("comandos aprobados, conectores y servidores", () => {
    expect(ruleLabel("Bash:push")).toBe("subir cambios (git push)");
    expect(ruleLabel("cmd:herdr agent")).toBe("ejecutar «herdr agent …»");
    expect(ruleLabel("tool:mcp__claude_ai_Gmail__create_draft")).toBe("Gmail: create draft");
    expect(ruleLabel("tool:mcp__huggingface__create_repo")).toBe("huggingface: create repo");
  });
});
