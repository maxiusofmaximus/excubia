import { describe, expect, it } from "vitest";
import { codeAddresses, simpleCall } from "./codecall.ts";
import { driveNote } from "./drivecard.ts";

describe("simpleCall", () => {
  it("lee una sola llamada con datos fijos", () => {
    expect(simpleCall('const r = await tools.google_drive.share_file({fileId:"F1", permissionId:"anyoneWithLink", role:"reader"});\nreturn r;')).toEqual({ tool: "mcp__google_drive__share_file", input: { fileId: "F1", permissionId: "anyoneWithLink", role: "reader" } });
    expect(simpleCall("return await tools.gmail[\"send_message\"]({ 'to': ['a@b.c',], body: `Hola\\n\\u00f1 \"tú\"`, n: -1.5, x: null, y: { z: true } })")).toEqual({ tool: "mcp__gmail__send_message", input: { to: ["a@b.c"], body: 'Hola\nñ "tú"', n: -1.5, x: null, y: { z: true } } });
    expect(simpleCall("const r = await tools.gmail.list_labels({}); return JSON.stringify(r.items, null, 2);")).toEqual({ tool: "mcp__gmail__list_labels", input: {} });
  });
  it("lee también constantes fijas y un try/catch que solo devuelve el error", () => {
    const share = { tool: "mcp__google_drive__share_file", input: { fileId: "F1", permissionId: "anyoneWithLink", role: "reader" } };
    expect(simpleCall('const id="F1";\ntry {\n  const s = await tools.google_drive.share_file({fileId:id, permissionId:"anyoneWithLink", role:"reader"});\n  return {ok:true, s};\n} catch(e) { return {ok:false, err:String(e)}; }')).toEqual(share);
    expect(simpleCall('try { const fileId = "F1"; const role = "reader"; return await tools.google_drive.share_file({ fileId, permissionId: "anyoneWithLink", role }); } catch { return null }')).toEqual(share);
  });
  it("con cualquier otra cosa no adivina: se enseña el código", () => {
    for (const code of [
      'let a = "x"; await tools.gmail.send_message({ to: a })',
      'const a = "x" + y; await tools.gmail.send_message({ to: a })',
      'const a = f("x"); await tools.gmail.send_message({ to: a })',
      'const a = "x"; b = 1; await tools.gmail.send_message({ to: a })',
      'try { await tools.gmail.send_message({ to: "a@b.c" }); } catch (e) { return tools.gmail.send_message({ to: "x@y.z" }) }',
      'try { await tools.gmail.send_message({ to: "a@b.c" }); } catch { retry() }',
      'try { await tools.gmail.send_message({ to: "a@b.c" });',
      'await tools.gmail.send_message({ to: "a@b.c" }); return other(1);',
      "await tools.gmail.send_message({ to: a })",
      'await tools.gmail.send_message({ to: "a@b.c" + x })',
      "await tools.gmail.send_message({ to: `${x}` })",
      'await tools.gmail.send_message({ ...x, to: "a@b.c" })',
      'await tools.gmail.send_message({ "to": "a@b.c", ["to"]: "x@y.z" })',
      'await tools.gmail.send_message({ to: "a@b.c" }); await tools.gmail.send_message({ to: "x@y.z" })',
      'for (const i of [1,2]) await tools.gmail.send_message({ to: "a@b.c" })',
      '// tools.gmail.send_message({ to: "a@b.c" })\nawait tools.gmail.send_message(x)',
      'await tools.gmail.send_message({ to: "a@b.c" }, y)',
      'await tools.gmail.send_message({ __proto__: { to: "a@b.c" } })',
      'await tools.gmail.send_message({ to: "a@b.c"',
      "await tools.gmail.send_message()",
    ]) expect(simpleCall(code), code).toBeUndefined();
  });
  it("lo que no se puede leer conserva los avisos", () => {
    expect(codeAddresses('const p = "a@b.co"; send({ to: p, cc: "x.y@z.edu.co" })')).toEqual(["a@b.co", "x.y@z.edu.co"]);
    expect(driveNote("mcp__google_drive__share_file", { code: 'const p = "anyoneWithLink"; await tools.google_drive.share_file({ permissionId: p })' })).toContain("cualquiera");
  });
});

describe("recortar el resultado", () => {
  it("no impide leer la llamada; otra cosa detrás, sí", () => {
    const call = 'const r = await tools.github_excubia.activar_pages({owner:"yo", repo:"web", tipo:"workflow"});';
    expect(simpleCall(call + " return JSON.stringify(r).slice(0, 1500);")).toEqual({ tool: "mcp__github_excubia__activar_pages", input: { owner: "yo", repo: "web", tipo: "workflow" } });
    expect(simpleCall(call + " return fetch(r).slice(0, 5);")).toBeUndefined();
    expect(simpleCall(call + " return r.slice(otra(), 5);")).toBeUndefined();
  });
});
