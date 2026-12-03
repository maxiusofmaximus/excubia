// Run with: node --test tooling/approval-mail-names.test.mjs
// A mail approval card in the chat shows the name the person typed for the account, even when it
// appears before Correo or a draft was ever opened (and after a restart, when nothing is remembered).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

// A tolerant stand-in for the few DOM parts the card touches: it keeps text and children so the
// test can read what the card shows; every other method is a no-op.
function fakeNode(tag) {
  const node = {
    tag,
    className: "",
    textContent: "",
    children: [],
    dataset: {},
    attributes: {},
    style: {},
    append(...kids) {
      this.children.push(...kids);
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  };
  return node;
}
globalThis.window = {};
globalThis.document = { createElement: fakeNode, createTextNode: (text) => ({ textContent: text }) };

const { mailDigest, renderApprovalCard } = await import("../ui/approval-card.js");
const { resetAccountNames, shownAccountName, rememberAccountNames } = await import("../ui/mail-model.js");
const { t } = await import("../ui/i18n.js");

function walk(node, visit) {
  visit(node);
  for (const kid of node.children || []) walk(kid, visit);
}

// The text shown next to the «Cuenta» label of a card's digest.
function accountRow(root) {
  let shown;
  walk(root, (node) => {
    if (node.tag === "dl" && node.className === "mail-digest") {
      const at = node.children.findIndex((kid) => kid.tag === "dt" && kid.textContent === t("mail.digest.account"));
      shown = node.children[at + 1];
    }
  });
  return shown;
}

const hostList = [
  { label: "Prueba-ficticia", display_name: "Prueba ficticia", tenant: "consumers", upn: "a@b.invalid" },
  { label: "viejo", display_name: "viejo", tenant: "consumers", upn: "v@b.invalid" },
];
const entry = {
  id: "ap1",
  tool: "mail.send",
  status: "pending",
  action_digest: "0123456789abcdef0123456789abcdef",
  expires_at: "",
  details: { account: "Prueba-ficticia", from: "a@b.invalid", to: ["c@d.invalid"], subject: "Hola" },
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => resetAccountNames());

test("a mail card drawn before any settings visit ends up with the typed name", async () => {
  let asked = 0;
  const fetchAccounts = async () => {
    asked += 1;
    return hostList;
  };
  const row = accountRow(mailDigest(entry.details, fetchAccounts));
  assert.equal(row.textContent, "Prueba-ficticia", "the label is the placeholder until the list arrives");
  await settle();
  assert.equal(row.textContent, "Prueba ficticia");
  assert.equal(asked, 1);
  assert.equal(shownAccountName("Prueba-ficticia"), "Prueba ficticia");
});

test("the whole mail card gets the typed name in place, with the host's list read once for two cards", async () => {
  let asked = 0;
  const fetchAccounts = async () => {
    asked += 1;
    return hostList;
  };
  const first = accountRow(mailDigest(entry.details, fetchAccounts));
  const second = accountRow(mailDigest({ ...entry.details, account: "viejo" }, fetchAccounts));
  await settle();
  assert.equal(first.textContent, "Prueba ficticia");
  assert.equal(second.textContent, "viejo");
  assert.equal(asked, 1);
});

test("renderApprovalCard shows the typed name through the same path", async () => {
  // The card reads the list through the desktop's host call; without Tauri it falls back to the label.
  const card = renderApprovalCard(entry, Date.now(), "");
  const row = accountRow(card);
  assert.ok(row, "the card has the account row");
  assert.equal(row.textContent, "Prueba-ficticia");
  rememberAccountNames(hostList);
  assert.equal(accountRow(renderApprovalCard(entry, Date.now(), "")).textContent, "Prueba ficticia");
});

test("a card for a label the list does not have keeps the label; a failing host shows no error", async () => {
  const lost = accountRow(mailDigest({ ...entry.details, account: "desconocida" }, async () => hostList));
  await settle();
  assert.equal(lost.textContent, "desconocida");
  resetAccountNames();
  const failing = accountRow(
    mailDigest(entry.details, async () => {
      throw new Error("host down: token=SECRETO");
    }),
  );
  await settle();
  assert.equal(failing.textContent, "Prueba-ficticia");
  assert.doesNotMatch(JSON.stringify(failing), /SECRETO|host down/);
});

test("an old host (a list without display_name, or a bad answer) keeps the label", async () => {
  const old = accountRow(mailDigest(entry.details, async () => [{ label: "Prueba-ficticia" }]));
  await settle();
  assert.equal(old.textContent, "Prueba-ficticia");
  resetAccountNames();
  const odd = accountRow(mailDigest(entry.details, async () => "not a list"));
  await settle();
  assert.equal(odd.textContent, "Prueba-ficticia");
});
