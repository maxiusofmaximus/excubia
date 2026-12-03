// Run with: node --test tooling/alpha16-css-findings.test.mjs
// The layout and look findings of the alpha.15 sandbox run (sandbox-publico/HALLAZGOS.md), read from
// the stylesheets: I-01 and I-03 (the AI notice at the top of the conversation), P-03 (the title of
// the chat is not shouted in capitals) and P-06 (the onboarding titles take focus without a frame).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const stylesheet = (file) => readFileSync(new URL(`../ui/${file}`, import.meta.url), "utf8");

// Declarations of the rule whose selector starts a line and is followed by `{`.
function declarations(source, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = source.match(new RegExp(`(?:^|\\n)${escaped} \\{([^}]*)\\}`));
  assert.ok(match, `falta la regla ${selector}`);
  return Object.fromEntries(
    match[1]
      .split(";")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const [property, ...value] = line.split(":");
        return [property.trim(), value.join(":").trim()];
      }),
  );
}

// The notice's text column keeps a readable measure: its flex basis is at least 240 px.
function basisPx(flex) {
  const parts = flex.split(/\s+/);
  const basis = parts[2] || "";
  const px = basis.match(/^(\d+(?:\.\d+)?)px$/);
  return px ? Number(px[1]) : 0;
}

test("I-03: the text of the AI notice has a readable column, and the buttons wrap instead of squeezing it", () => {
  const css = stylesheet("chat.css");
  const banner = declarations(css, ".chat-banner");
  assert.equal(banner["flex-wrap"], "wrap", "los botones bajan debajo cuando no caben");

  const text = declarations(css, ".chat-banner .banner-text");
  assert.ok(text.flex, "el texto del aviso tiene su propia regla de ancho");
  assert.ok(basisPx(text.flex) >= 240, `ancho base del texto demasiado estrecho: ${text.flex}`);
  assert.equal(text["min-width"], "0");
});

test("I-01: the notice cannot take the thread's room: it has a height cap and scrolls inside itself", () => {
  const banner = declarations(stylesheet("chat.css"), ".chat-banner");
  assert.match(banner["max-height"] || "", /vh|min\(/, "el aviso tiene tope de altura");
  assert.equal(banner["overflow-y"], "auto");
});

test("P-03: the title of the chat keeps the capitals and the case of the message", () => {
  const title = declarations(stylesheet("comic.css"), ".thread-title h1");
  assert.equal(title["text-transform"], "none");
});

test("P-06: a title that takes focus for screen readers shows no dark frame", () => {
  const rule = declarations(stylesheet("onboarding.css"), '.view-onboarding h1[tabindex="-1"]:focus');
  assert.equal(rule.outline, "none");
});
