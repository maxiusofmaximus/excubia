import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { localIntegrations } from "./local.ts";

it("si el servicio corta al conectar, se prueba otra vez; una herramienta nunca se repite", async () => {
  const seen: string[] = [];
  const s = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      const { method } = JSON.parse(body) as { method: string };
      seen.push(method);
      if (seen.filter((m) => m === method).length === 1) return void req.socket.destroy();
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/mcp`;
  const [i] = await localIntegrations([{ id: "supabase", url, headers: { Authorization: "Bearer x" }, lectura: true, libres: [], renueva: true }], "c");
  const post = (method: string, params = {}) => fetch(i!.url, { method: "POST", headers: { ...i!.headers, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  expect((await post("initialize")).status).toBe(200);
  expect((await post("tools/call", { name: "create_project", arguments: {} })).status).toBe(502);
  expect(seen).toEqual(["initialize", "initialize", "tools/call"]);
  s.close();
});
