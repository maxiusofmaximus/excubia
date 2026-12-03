// Run with: node --test tooling/engine-check-model.test.mjs
// «Alfred todavía no puede trabajar»: what the first screen says when no program can answer Alfred.

import { test } from "node:test";
import assert from "node:assert/strict";

import { dictionaries } from "../ui/i18n.js";
import { ENGINE_LINKS, engineNotice, recheckResult } from "../ui/engine-check-model.js";

const none = { available: false, found: [], outdated: [], companionMissing: false };

test("a clean PC gets the two official pages and the way to check again", () => {
  const notice = engineNotice(none);
  assert.equal(notice.kind, "missing");
  assert.equal(notice.text, "engine.missing");
  assert.deepEqual(
    notice.links.map((link) => link.url),
    [ENGINE_LINKS.claude, ENGINE_LINKS.opencode],
  );
  for (const link of notice.links) assert.ok(link.url.startsWith("https://"), link.url);
});

test("nothing is shown when Alfred can work, before the host answers, or on another PC", () => {
  assert.equal(engineNotice({ ...none, available: true }), null);
  assert.equal(engineNotice(null), null);
  assert.equal(engineNotice(none, { local: false }), null);
});

test("a program that is too old asks to update it, and a broken install asks to install again", () => {
  assert.equal(engineNotice({ ...none, outdated: ["opencode"] }).kind, "outdated");
  const broken = engineNotice({ ...none, companionMissing: true });
  assert.equal(broken.kind, "broken");
  assert.deepEqual(broken.links, [], "nothing to download: the app itself is incomplete");
});

test("the answer to «Comprobar de nuevo» is a sentence either way", () => {
  assert.equal(recheckResult({ ...none, available: true }), "engine.ready");
  assert.equal(recheckResult(none), "engine.still_missing");
  assert.equal(recheckResult(null), "engine.check_failed");
});

test("every text the notice uses exists in both languages and speaks without jargon", () => {
  const keys = new Set([
    "engine.title",
    "engine.recheck",
    "engine.checking",
    "engine.ready",
    "engine.still_missing",
    "engine.check_failed",
  ]);
  for (const notice of [engineNotice(none), engineNotice({ ...none, outdated: ["claude"] }), engineNotice({ ...none, companionMissing: true })]) {
    keys.add(notice.text);
    for (const link of notice.links) keys.add(link.label);
  }
  for (const code of ["es", "en"]) {
    for (const key of keys) {
      const text = dictionaries[code][key];
      assert.ok(text, `${code}: falta ${key}`);
      for (const jargon of [/\bCLI\b/, /\bMCP\b/, /\bhost\b/i, /\bmotor\b/i, /\bengine\b/i]) {
        assert.doesNotMatch(text, jargon, `${code} ${key}: «${text}»`);
      }
    }
  }
});

test("the OpenCode button lands on the Desktop download, not on the home page", () => {
  const url = new URL(ENGINE_LINKS.opencode);
  assert.equal(url.hostname, "opencode.ai");
  assert.equal(url.hash, "#desktop");
  for (const language of ["es", "en"]) {
    assert.match(dictionaries[language]["engine.missing"], /Desktop/);
  }
});

test("the notice says what to do when Edge asks to keep the download", () => {
  // alpha.16 sandbox I-D: Edge held the OpenCode installer until «Conservar» was pressed in the downloads list.
  assert.match(dictionaries.es["engine.missing"], /Edge[^.]*descarga no es habitual[^.]*«Conservar»/);
  assert.match(dictionaries.en["engine.missing"], /Edge[^.]*download is not common[^.]*“Keep”/);
});
