import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { Aloud, sayAloud } from "./aloud";
import { speakText } from "./speech";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./speech", () => ({ speakText: vi.fn() }));

describe("con qué voz se dice", () => {
  it("si ElevenLabs falla, avisa y habla la de este PC", async () => {
    vi.mocked(invoke).mockResolvedValue(true);
    vi.mocked(speakText).mockReset().mockRejectedValueOnce("sin créditos").mockResolvedValue();
    const warn = vi.fn();
    await sayAloud("Hecho.", warn);
    expect(warn).toHaveBeenCalledWith("ElevenLabs no pudo hablar y usé la voz de este PC. sin créditos");
    expect(vi.mocked(speakText).mock.calls.map((c) => c[2])).toEqual(["nube", "pc"]);
  });
  it("sin ElevenLabs, la de este PC a la primera", async () => {
    vi.mocked(invoke).mockResolvedValue(false);
    vi.mocked(speakText).mockReset().mockResolvedValue();
    await sayAloud("Hecho.", vi.fn());
    expect(vi.mocked(speakText).mock.calls.map((c) => c[2])).toEqual(["pc"]);
  });
});

const c = "c1";
describe("resumen hablado", () => {
  it("se dice al terminar, no antes", () => {
    const a = new Aloud();
    expect(a.on({ type: "aloud", conversationId: c, text: "Ya está." })).toBeUndefined();
    expect(a.on({ type: "done", conversationId: c, result: "largo" })).toBe("Ya está.");
    expect(a.on({ type: "done", conversationId: c })).toBeUndefined();
  });
  it("sin resumen de Alfred, el principio de la respuesta; con un fallo, nada", () => {
    const a = new Aloud();
    expect(a.on({ type: "done", conversationId: c, result: "Listo." })).toBe("Listo.");
    a.on({ type: "engine_error", conversationId: c });
    expect(a.on({ type: "done", conversationId: c, result: "x" })).toBeUndefined();
  });
  it("no mezcla conversaciones ni arrastra el de un mensaje anterior", () => {
    const a = new Aloud();
    a.on({ type: "aloud", conversationId: "otra", text: "De otra." });
    a.on({ type: "aloud", conversationId: c, text: "Viejo." });
    a.on({ type: "user", conversationId: c, text: "sigue" });
    expect(a.on({ type: "done", conversationId: c })).toBeUndefined();
  });
});
