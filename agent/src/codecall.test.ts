import { describe, expect, it } from "vitest";
import { codeAddresses, simpleCall } from "./codecall.ts";
import { driveNote } from "./drivecard.ts";

describe("simpleCall", () => {
  it("lee una sola llamada con datos fijos", () => {
    expect(simpleCall('const r = await tools.google_drive.share_file({fileId:"F1", permissionId:"anyoneWithLink", role:"reader"});\nreturn r;')).toEqual({ tool: "mcp__google_drive__share_file", input: { fileId: "F1", permissionId: "anyoneWithLink", role: "reader" } });
    expect(simpleCall("return await tools.gmail[\"send_message\"]({ 'to': ['a@b.c',], body: `Hola\\n\\u00f1 \"tú\"`, n: -1.5, x: null, y: { z: true } })")).toEqual({ tool: "mcp__gmail__send_message", input: { to: ["a@b.c"], body: 'Hola\nñ "tú"', n: -1.5, x: null, y: { z: true } } });
    expect(simpleCall("const r = await tools.gmail.list_labels({}); return JSON.stringify(r.items, null, 2);")).toEqual({ tool: "mcp__gmail__list_labels", input: {} });
  });
  it("con cualquier otra cosa no adivina: se enseña el código", () => {
    for (const code of [
      'const a = "x"; await tools.gmail.send_message({ to: a })',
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
