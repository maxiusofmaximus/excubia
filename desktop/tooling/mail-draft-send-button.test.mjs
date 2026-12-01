// Run with: node --test tooling/mail-draft-send-button.test.mjs
// The draft screen needs a browser. This test gives it the smallest stand-in that
// lets openDraft run, then checks that «Enviar» is hidden while the draft loads and
// shown only once it has loaded (109d3644).
import { test } from "node:test";
import assert from "node:assert/strict";

class FakeClassList {
  constructor() {
    this.names = new Set();
  }
  add(...names) {
    for (const name of names) this.names.add(name);
  }
  remove(...names) {
    for (const name of names) this.names.delete(name);
  }
  toggle(name, force) {
    const on = force === undefined ? !this.names.has(name) : Boolean(force);
    if (on) this.names.add(name);
    else this.names.delete(name);
    return on;
  }
  contains(name) {
    return this.names.has(name);
  }
}

class FakeNode {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.classList = new FakeClassList();
    this.children = [];
    this.dataset = {};
    this.style = {};
    this.attributes = {};
    this.textContent = "";
    this.value = "";
    this.disabled = false;
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes) {
    this.children = nodes;
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  removeAttribute(name) {
    delete this.attributes[name];
  }
  addEventListener() {}
  removeEventListener() {}
  focus() {}
  blur() {}
  scrollIntoView() {}
  select() {}
  remove() {}
}

// core.js reads window.__TAURI__ once, when it first loads. The stand-in is therefore
// installed once, and each test points it at its own command handler.
let handler = null;
const byId = new Map();

function node(id) {
  if (!byId.has(id)) {
    const el = new FakeNode();
    el.id = id;
    byId.set(id, el);
  }
  return byId.get(id);
}

class Inert {
  observe() {}
  unobserve() {}
  disconnect() {}
}

globalThis.window = {
  __TAURI__: { core: { invoke: (command, args) => handler(command, args) } },
  addEventListener() {},
  removeEventListener() {},
};
globalThis.document = {
  getElementById: node,
  createElement: (tag) => new FakeNode(tag),
  createTextNode: (text) => ({ textContent: String(text) }),
  addEventListener() {},
  removeEventListener() {},
  querySelector: () => null,
  querySelectorAll: () => [],
  body: new FakeNode("body"),
  documentElement: new FakeNode("html"),
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
// Observers and media queries that the screen modules create when they load; the
// draft flow itself never runs them.
globalThis.MutationObserver = Inert;
globalThis.ResizeObserver = Inert;
globalThis.IntersectionObserver = Inert;
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

const { openDraft } = await import("../ui/mail-draft.js");

function fresh(next) {
  byId.clear();
  handler = next;
}

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const ACCOUNTS = [{ label: "trabajo", send_enabled: true }];

test("«Enviar» stays hidden while the draft loads and appears once it has loaded", async () => {
  const draft = deferred();
  fresh(async (command) => {
    if (command === "mail_draft") return draft.promise;
    if (command === "mail_accounts") return ACCOUNTS;
    return null;
  });

  const opening = openDraft("trabajo", "drf_1");
  const send = node("mail-send");

  assert.equal(send.classList.contains("hidden"), true, "hidden while the draft is loading");

  draft.resolve({ account: "trabajo", to: [], cc: [], attachments: [], body: "Hola" });
  await opening;

  assert.equal(send.classList.contains("hidden"), false, "shown once the draft has loaded");
});

test("a failed load keeps «Enviar» hidden", async () => {
  fresh(async (command) => {
    if (command === "mail_draft") throw new Error("no draft");
    if (command === "mail_accounts") return ACCOUNTS;
    return null;
  });

  await openDraft("trabajo", "drf_2");

  assert.equal(node("mail-send").classList.contains("hidden"), true);
});
