// Run with: node --test tooling/calendar-datetime.test.mjs
// Sandbox run of alpha.15, I-02: typing «15122026» then «1000» into an event's start left the year at
// «202610» and the hour empty. The form now keeps the date and the time in two inputs, and the date
// moves on to the time by itself once its year has four digits. These rules need no DOM.
import { test } from "node:test";
import assert from "node:assert/strict";

import { joinDateTime, splitDateTime, yearJustCompleted } from "../ui/calendar-model.js";

test("the year counts as complete once it has four digits, and only at that moment", () => {
  // Typing «2026» goes 2 → 20 → 202 → 2026; the browser pads a short year with zeros.
  assert.equal(yearJustCompleted("0202-12-15", "2026-12-15"), true);
  assert.equal(yearJustCompleted("2026-12-15", "2026-12-15"), false, "a year already complete does not jump again");
  assert.equal(yearJustCompleted("2026-12-15", "202610-12-15"), false, "a sixth digit is not a new jump");
  assert.equal(yearJustCompleted("0002-12-15", "0202-12-15"), false, "three digits are not yet a year");
  assert.equal(yearJustCompleted("", ""), false);
  assert.equal(yearJustCompleted("", "2026-12-15"), true);
});

test("date and time join into the host's local form, and only when both are there", () => {
  assert.equal(joinDateTime("2026-12-15", "10:00"), "2026-12-15T10:00");
  assert.equal(joinDateTime("2026-12-15", ""), "", "a missing time is missing, not a guessed one");
  assert.equal(joinDateTime("", "10:00"), "");
});

test("a stored start or end splits back into its date and its time", () => {
  assert.deepEqual(splitDateTime("2026-12-15T10:30"), { date: "2026-12-15", time: "10:30" });
  assert.deepEqual(splitDateTime("2026-12-15"), { date: "2026-12-15", time: "" });
  assert.deepEqual(splitDateTime(""), { date: "", time: "" });
  assert.deepEqual(splitDateTime(undefined), { date: "", time: "" });
});

// The form uses a date input and a time input, and the day moves on to the time (the native
// «datetime-local» took the year without end: that is the bug).
test("the form's edges are a date input and a time input, and the day hands over to the time", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../ui/calendar-form.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /datetime-local/);
  assert.match(source, /date\.type = "date"/);
  assert.match(source, /time\.type = "time"/);
  assert.match(source, /yearJustCompleted\(previous, date\.value\)/);
});
