import { describe, expect, it } from "vitest";
import { openTurn } from "./openturn.ts";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tasks = (n: number, ambient = false) => ({ type: "system", subtype: "background_tasks_changed", tasks: Array.from({ length: n }, () => ({ ambient })) });

function start(graceMs = 30) {
  const turn = openTurn("hola", graceMs);
  const state = { text: "", closed: false };
  const done = (async () => {
    for await (const m of turn.prompt) state.text = String(m.message.content);
    state.closed = true;
  })();
  return { turn, state, done };
}

describe("openTurn", () => {
  it("sin trabajo en segundo plano se cierra al responder", async () => {
    const { turn, state, done } = start();
    turn.see({ type: "assistant" });
    await wait(5);
    expect(state).toEqual({ text: "hola", closed: false });
    turn.see({ type: "result" });
    await done;
    expect(state.closed).toBe(true);
  });
  it("con un trabajo vivo sigue abierto, también mientras Alfred lo retoma", async () => {
    const { turn, state, done } = start();
    turn.see(tasks(1));
    turn.see({ type: "result" });
    await wait(60);
    expect(state.closed).toBe(false);
    turn.see(tasks(0));
    turn.see({ type: "assistant" });
    await wait(60);
    expect(state.closed).toBe(false);
    turn.see({ type: "result" });
    await done;
  });
  it("si el trabajo acaba y Alfred no sigue, se cierra solo", async () => {
    const { turn, done } = start();
    turn.see(tasks(1));
    turn.see({ type: "result" });
    turn.see(tasks(0));
    await done;
  });
  it("lo que solo vigila no lo mantiene abierto", async () => {
    const { turn, done } = start();
    turn.see(tasks(2, true));
    turn.see({ type: "result" });
    await done;
  });
  it("al parar o fallar se cierra", async () => {
    const { turn, done } = start();
    turn.see(tasks(1));
    turn.close();
    await done;
  });
});
