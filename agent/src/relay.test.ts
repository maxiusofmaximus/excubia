import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { localIntegrations } from "./local.ts";

it("con sesión, la llamada lleva su sesión y no se repite si se corta", async () => {
  const seen: { session: unknown; version: unknown; body: string }[] = [];
  let cut = false;
  const s = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      seen.push({ session: req.headers["mcp-session-id"], version: req.headers["mcp-protocol-version"], body });
      if (cut) return void req.socket.destroy();
      res.writeHead(200, { "content-type": "application/json" }).end('{"jsonrpc":"2.0","id":1,"result":{}}');
    });
  });
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/mcp`;
  const [i] = await localIntegrations([{ id: "aws", url, headers: { Authorization: "Bearer x" }, lectura: false, libres: [], renueva: true }], "c");
  const sent = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "aws___run_script", arguments: {} } });
  const call = () => fetch(i!.url, { method: "POST", headers: { ...i!.headers, "content-type": "application/json", "mcp-session-id": "s1", "mcp-protocol-version": "2025-06-18" }, body: sent });
  expect((await call()).status).toBe(200);
  expect(seen).toEqual([{ session: "s1", version: "2025-06-18", body: sent }]);
  cut = true;
  expect((await call()).status).toBe(502);
  expect(seen).toHaveLength(2);
  s.close();
});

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
