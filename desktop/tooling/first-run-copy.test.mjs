// Run with: node --test tooling/first-run-copy.test.mjs
// The first minutes of a new user: no security word without its context, and no field left for them
// to guess (alpha.15, findings I3 and P2 of the sandbox run).

import { test } from "node:test";
import assert from "node:assert/strict";

import { dictionaries } from "../ui/i18n.js";
import { systemZone } from "../ui/calendar-model.js";

for (const code of ["es", "en"]) {
  test(`${code}: the plain history says it is normal, that nothing is needed now, and what protecting gives`, () => {
    const text = dictionaries[code]["vault.state_plain"];
    assert.match(text, code === "es" ? /normal al empezar/ : /normal at the start/);
    assert.match(text, code === "es" ? /no hace falta hacer nada/ : /nothing to do/);
    assert.match(text, code === "es" ? /privacidad/ : /privacy/);
    // The bare alarm of the sandbox run is gone.
    assert.doesNotMatch(text, /sin cifrar|unencrypted/i);
  });

  test(`${code}: the title of the row does not claim an encryption the history does not have yet`, () => {
    assert.doesNotMatch(dictionaries[code]["settings.vault_title"], /cifrad|encrypted/i);
  });

  test(`${code}: an unset time zone asks to choose one, in words and not as «sin fijar»`, () => {
    const text = dictionaries[code]["calendar.zone_summary_unset"];
    assert.match(text, code === "es" ? /por elegir/ : /to choose/);
    assert.doesNotMatch(text, /sin fijar|not set/i);
  });
}

test("the zone of this PC is offered only when the calendar would accept it", () => {
  assert.equal(systemZone(() => "Europe/Madrid"), "Europe/Madrid");
  assert.equal(systemZone(() => " America/Bogota "), "America/Bogota");
  assert.equal(systemZone(() => ""), "");
  assert.equal(systemZone(() => undefined), "");
  assert.equal(systemZone(() => "No/Existe"), "");
  assert.equal(systemZone(() => { throw new Error("sin Intl"); }), "");
});
