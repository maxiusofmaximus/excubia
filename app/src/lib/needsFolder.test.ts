import { expect, it } from "vitest";
import * as s from "./session";

it("pide la carpeta solo cuando hace falta, y se quita al elegirla o al escribir", () => {
  const reduce = s.reduce as (x: s.Session, e: s.AgentEvent) => s.Session;
  const denied = { type: "denied", tool: "Write", summary: "D:\\x\\a.txt", reason: "r" } as const;
  expect(reduce(s.initialSession, denied).needsFolder).toBeUndefined();
  const asked = reduce(s.initialSession, { ...denied, needsFolder: true });
  expect(asked.needsFolder).toBe("D:\\x\\a.txt");
  expect(reduce(asked, { type: "folder_changed", folder: "D:\\x" } as s.AgentEvent).needsFolder).toBeUndefined();
  expect(reduce(asked, { type: "user", text: "hola" } as s.AgentEvent).needsFolder).toBeUndefined();
});
