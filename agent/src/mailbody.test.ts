import { describe, expect, it } from "vitest";
import { htmlToText, textToHtml } from "./mailbody.ts";
import { checkMail, links, trackers } from "./mailcheck.ts";

const inner = (h: string) => h.replace(/^.*?<div[^>]*>/, "").replace(/<\/div><\/body><\/html>$/, "");

describe("el texto del correo pasa a HTML", () => {
  it("el correo de la bitácora: párrafos, saltos de línea y el «1.» suelto como viñeta", () => {
    const t = "Cordial saludo, Don Jorge.\nLe envío adjunta la bitácora 9.\n\nEsta es la actividad del período:\n\n1.\nDel 24 de noviembre al 9 de diciembre. Elaboré el inventario.\n\nCordialmente,\nPedro";
    expect(inner(textToHtml(t))).toBe(
      '<p style="margin:0 0 12px 0">Cordial saludo, Don Jorge.<br>Le envío adjunta la bitácora 9.</p>' +
        '<p style="margin:0 0 12px 0">Esta es la actividad del período:</p>' +
        '<ul style="margin:0 0 12px 0"><li>Del 24 de noviembre al 9 de diciembre. Elaboré el inventario.</li></ul>' +
        '<p style="margin:0 0 12px 0">Cordialmente,<br>Pedro</p>',
    );
  });

  it("viñetas con «- » y numeradas con varios puntos", () => {
    expect(inner(textToHtml("- uno\n- dos"))).toBe('<ul style="margin:0 0 12px 0"><li>uno</li><li>dos</li></ul>');
    expect(inner(textToHtml("1. uno\n2. dos"))).toBe('<ol style="margin:0 0 12px 0"><li>uno</li><li>dos</li></ol>');
  });

  it("no deja colar HTML: enlaces, imágenes o scripts van como texto", () => {
    const h = textToHtml('Hola <img src="https://t.io/p.gif"> <a href="https://x">x</a> **ojo**');
    expect(h).not.toMatch(/<img|<a /);
    expect(h).toContain("&lt;img src=&quot;https://t.io/p.gif&quot;&gt;");
    expect(h).toContain("<b>ojo</b>");
  });

  it("el HTML que llega se lee como texto", () => {
    expect(htmlToText("<style>p{}</style><p>Hola&nbsp;Juan</p><ul><li>uno</li></ul><br>Fin &amp; ya")).toBe("Hola Juan\n\n- uno\n\nFin & ya");
  });
});

describe("seguridad del correo que llega", () => {
  const base = { from: "juan@sena.edu.co", text: "Por favor enviar la B # 9.", html: "<p>Por favor</p>", attachments: [] };
  it("un correo normal con todo en orden queda limpio", () => {
    const c = checkMail({ ...base, headers: [{ name: "Authentication-Results", value: "spf=pass smtp.mailfrom=sena.edu.co; dkim=pass; dmarc=pass" }] });
    expect(c.nivel).toBe("limpio");
    expect(c.senales).toEqual([]);
  });

  it("sin datos de autenticación queda desconocido; SPF cae a Received-SPF", () => {
    expect(checkMail({ ...base, headers: [] }).nivel).toBe("desconocido");
    expect(checkMail({ ...base, headers: [{ name: "Received-SPF", value: "Pass (protection.outlook.com)" }] }).autenticacion.spf).toBe("pass");
  });

  it("todo falla: posible phishing", () => {
    expect(checkMail({ ...base, headers: [{ name: "Authentication-Results", value: "spf=fail; dkim=fail; dmarc=fail" }] }).nivel).toBe("posible_phishing");
  });

  it("dice adjunto y no lo trae, o Responder a de otro dominio: sospechoso; un subdominio no cuenta", () => {
    const h = [{ name: "Authentication-Results", value: "spf=pass; dkim=pass; dmarc=pass" }];
    expect(checkMail({ ...base, text: "Le envío adjunto el informe", headers: h }).nivel).toBe("sospechoso");
    expect(checkMail({ ...base, headers: [...h, { name: "Reply-To", value: "x@gmail.com" }] }).senales[0]).toMatch(/Responder a/);
    expect(checkMail({ ...base, headers: [...h, { name: "Return-Path", value: "<bounce@correo.sena.edu.co>" }] }).nivel).toBe("limpio");
  });

  it("un boletín con todo en pass es masivo aunque su Return-Path sea del proveedor de envío", () => {
    const h = [{ name: "Authentication-Results", value: "spf=pass; dkim=pass; dmarc=pass" }, { name: "List-Unsubscribe", value: "<https://x>" }, { name: "Return-Path", value: "<b@mailchimp.com>" }];
    expect(checkMail({ ...base, headers: h }).nivel).toBe("masivo");
  });

  it("adjunto ejecutable: posible phishing", () => {
    const c = checkMail({ ...base, headers: [], attachments: [{ name: "Factura.pdf.exe" }, { name: "logo.png", isInline: true }] });
    expect(c.adjuntosPeligrosos).toEqual(["Factura.pdf.exe"]);
    expect(c.nivel).toBe("posible_phishing");
  });

  it("enlaces engañosos y rastreadores", () => {
    expect(links('<a href="https://login.evil.io/a">www.bancolombia.com</a><a href="https://sena.edu.co/x">Ver</a>')).toEqual([
      { href: "https://login.evil.io/a", host: "login.evil.io", shownHost: "bancolombia.com" },
      { href: "https://sena.edu.co/x", host: "sena.edu.co", shownHost: null },
    ]);
    expect(trackers('<img src="https://cdn.x.com/logo.png" width="200"><img src="https://open.t.com/o.gif" style="display:none"><img src="cid:abc">')).toEqual({ remoteImages: 2, pixels: ["open.t.com"] });
  });
});
