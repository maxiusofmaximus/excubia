// Proceso del agente: un solo agente principal sobre el Claude Agent SDK.
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
import { createSdkMcpServer, query, tool, type PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { decide } from "./policy.ts";
import { classifyEngineError } from "./errors.ts";
import { runCheck } from "./check.ts";
import { send, summarize, type Inbound } from "./protocol.ts";

const pending = new Map<string, (allow: boolean, always: boolean) => void>();
let current: AbortController | undefined;

const SYSTEM_APPEND = `Trabajas para una sola persona dentro de la carpeta que te ha concedido.
Haz el trabajo tú mismo: lee, edita, ejecuta y prueba. Lanza un subagente solo si una parte larga se puede hacer en paralelo.
Si te falta un acceso, una credencial o un archivo para seguir, usa la herramienta problema_avisar y para; no inventes valores.
Si un paso exige que la persona esté delante del PC (por ejemplo, confirmar algo en su navegador), dilo antes de empezar.
Antes de decir que has terminado, ejecuta las pruebas del proyecto si existen y di el resultado tal cual.`;

const excubiaTools = createSdkMcpServer({
  name: "excubia",
  version: "0.1.0",
  tools: [
    tool(
      "problema_avisar",
      "Avisa a la persona de que no puedes seguir porque te falta un acceso, una credencial o un archivo. No incluyas nunca valores secretos.",
      { que: z.string().describe("Qué falta, en una frase"), porque: z.string().describe("Para qué lo necesitas") },
      async ({ que, porque }) => {
        send({ type: "problem", que, porque });
        return { content: [{ type: "text", text: "Aviso entregado. Para aquí hasta que la persona responda." }] };
      },
    ),
  ],
});

async function runPrompt(msg: Extract<Inbound, { type: "prompt" }>): Promise<void> {
  current = new AbortController();
  const canUseTool = async (
    toolName: string,
    input: Record<string, unknown>,
    { suggestions }: { suggestions?: import("@anthropic-ai/claude-agent-sdk").PermissionUpdate[] },
  ): Promise<PermissionResult> => {
    const d = decide(toolName, input, msg.folder);
    if (d.kind === "allow") return { behavior: "allow", updatedInput: input };
    const id = randomUUID();
    send({ type: "approval_request", id, tool: toolName, summary: summarize(input), reason: d.reason });
    const [allow, always] = await new Promise<[boolean, boolean]>((resolve) =>
      pending.set(id, (a, al) => resolve([a, al])),
    );
    if (!allow) return { behavior: "deny", message: "La persona lo rechazó." };
    return { behavior: "allow", updatedInput: input, updatedPermissions: always ? suggestions : undefined };
  };

  try {
    for await (const m of query({
      prompt: msg.text,
      options: {
        cwd: msg.folder,
        resume: msg.sessionId,
        abortController: current,
        canUseTool,
        settingSources: ["user", "project"],
        mcpServers: { excubia: excubiaTools },
        systemPrompt: { type: "preset", preset: "claude_code", append: SYSTEM_APPEND },
      },
    })) {
      if (m.type === "system" && m.subtype === "init") send({ type: "session", sessionId: m.session_id });
      else if (m.type === "assistant") {
        if (m.error) send({ type: "engine_error", error: classifyEngineError({ assistantError: m.error }) });
        for (const block of m.message.content) {
          if (block.type === "text") send({ type: "text", text: block.text });
          else if (block.type === "tool_use")
            send({ type: "tool", name: block.name, summary: summarize(block.input as Record<string, unknown>) });
        }
      } else if (m.type === "result") {
        if (m.subtype === "success") {
          const check = await runCheck(msg.folder);
          if (check) send({ type: "check", ...check });
        } else
          send({ type: "engine_error", error: classifyEngineError({ text: m.errors?.join("\n") ?? m.subtype }) });
        send({
          type: "done",
          sessionId: m.session_id,
          result: m.subtype === "success" ? m.result : undefined,
          costUsd: m.total_cost_usd,
          turns: m.num_turns,
        });
      }
    }
  } catch (err) {
    if (!current.signal.aborted)
      send({ type: "engine_error", error: classifyEngineError({ text: err instanceof Error ? err.message : String(err) }) });
  } finally {
    current = undefined;
  }
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg: Inbound;
  try {
    msg = JSON.parse(line) as Inbound;
  } catch {
    return;
  }
  if (msg.type === "prompt") void runPrompt(msg);
  else if (msg.type === "approval") {
    pending.get(msg.id)?.(msg.allow, msg.always ?? false);
    pending.delete(msg.id);
  } else if (msg.type === "stop") current?.abort();
});
send({ type: "ready" });
