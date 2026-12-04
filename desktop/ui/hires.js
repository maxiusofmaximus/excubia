// «Tu equipo»: the professionals contracted on this host, grouped by area, above
// the live agents of the Equipo view, which it never replaces. The buttons show
// only when this device holds APPROVE; without it the list stays, with the grant.

import { t } from "./i18n.js";
import { $, app, invoke } from "./core.js";
import { avatarElement } from "./avatar.js";
import { friendlyError } from "./friendly-error.js";
import { errorState } from "./empty-state.js";
import { currentDeviceId, grantCommand } from "./approval-model.js";
import {
  activeHires,
  groupByArea,
  leadView,
  leaderCount,
  readStateText,
  showsHireButton,
  showsHireSection,
} from "./hires-model.js";
import { installHireDialogs, openHireActions } from "./hire-dialogs.js";
import { installHireSheet, renderHireSheet } from "./hire-sheet.js";
import { roleLabel } from "./catalog-labels.js";
import { chat } from "./chatstate.js";

const team = { catalog: null, hires: [], canHire: false, readError: null };
let afterChange = () => {};

export function teamHired() {
  return activeHires(team.hires).length;
}

// The project leads of the bootstrap: they count as the team when nobody is hired.
export function teamLeaders() {
  return leaderCount(chat.home?.bootstrap?.projects);
}

export function teamSnapshot() {
  return team;
}

export async function refreshTeam() {
  try {
    const [catalog, list] = await Promise.all([invoke("team_roles"), invoke("team_hires")]);
    Object.assign(team, { catalog, hires: list.hires, canHire: list.can_hire, readError: null });
  } catch (error) {
    // A 403 waits for the grant; anything else can be read again.
    const waiting = readStateText(error);
    team.readError = waiting ? { text: waiting, retry: false } : { text: friendlyError(error), retry: true };
  }
  renderTeam();
  return team;
}

function roleTitle(hire) {
  return roleLabel(team.catalog?.roles.find((role) => role.id === hire.role)) || "";
}

function hireRow(hire) {
  const item = document.createElement("li");
  const row = document.createElement(team.canHire ? "button" : "div");
  row.className = "hire-row";
  if (team.canHire) {
    row.type = "button";
    row.setAttribute(
      "aria-label",
      roleTitle(hire)
        ? t("hires.options_of_role", { name: hire.name, role: roleTitle(hire) })
        : t("hires.options_of", { name: hire.name }),
    );
    row.addEventListener("click", () => openHireActions(hire));
  }
  const face = avatarElement({ name: hire.name, characterId: hire.avatar, px: 44, faceFromName: false });
  const text = document.createElement("span");
  text.className = "hire-text";
  const name = document.createElement("span");
  name.className = "hire-name";
  name.textContent = hire.name;
  const title = document.createElement("span");
  title.className = "hire-title";
  title.textContent = roleTitle(hire);
  text.append(name, title);
  row.append(face, text);
  if (team.canHire) {
    const chevron = document.createElement("span");
    chevron.className = "hire-chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.textContent = "›";
    row.append(chevron);
  }
  item.append(row);
  return item;
}

// The lead is on the team for good: a card with no button, no checkbox and no way to dismiss him.
function leadCard() {
  const view = leadView(team.catalog?.roles || []);
  const item = document.createElement("li");
  const row = document.createElement("div");
  row.className = "hire-row lead-row";
  const face = avatarElement({ name: view.name, characterId: view.avatar, px: 44, faceFromName: false });
  const text = document.createElement("span");
  text.className = "hire-text";
  const name = document.createElement("span");
  name.className = "hire-name";
  name.textContent = view.name;
  const title = document.createElement("span");
  title.className = "hire-title";
  title.textContent = view.title;
  text.append(name, title);
  row.append(face, text);
  item.append(row);
  return item;
}

// Drawn on its own, above «Contratados»: it shows even with nobody hired, and never counts as a hire.
export function renderLead() {
  const list = document.createElement("ul");
  list.className = "hire-list";
  list.setAttribute("role", "list");
  list.append(leadCard());
  $("team-lead-body").replaceChildren(list);
}

function groupBlock(group) {
  const section = document.createElement("section");
  section.className = "hire-group";
  section.setAttribute("aria-label", group.label);
  const heading = document.createElement("h3");
  heading.className = "hire-group-title";
  heading.textContent = group.label;
  const list = document.createElement("ul");
  list.className = "hire-list";
  list.setAttribute("role", "list");
  list.append(...group.hires.map(hireRow));
  section.append(heading, list);
  return section;
}

const TEAM_GRANT_LEDE = t("hires.grant_lede");

// The APPROVE notice with the command that grants it; each screen words its own lede.
export function grantNote(lede = TEAM_GRANT_LEDE) {
  const note = document.createElement("div");
  note.className = "hire-note";
  const text = document.createElement("p");
  text.textContent = lede;
  const code = document.createElement("code");
  code.className = "approval-grant";
  code.textContent = grantCommand(currentDeviceId() || app.boot?.device_id);
  note.append(text, code);
  return note;
}

function readErrorBlock({ text, retry }) {
  if (retry) return errorState(text, refreshTeam);
  const note = document.createElement("p");
  note.className = "hint";
  note.textContent = text;
  return note;
}

function bodyBlocks() {
  if (team.readError) return [readErrorBlock(team.readError)];
  const blocks = [];
  if (!team.canHire) blocks.push(grantNote());
  // Nobody hired: the one empty sentence lives in «Tu equipo», so this list stays quiet.
  blocks.push(...groupByArea(team.hires, team.catalog?.areas || []).map(groupBlock));
  return blocks;
}

function renderTeam() {
  renderLead();
  $("btn-hire").classList.toggle("hidden", !showsHireButton(team));
  // Nobody hired: the team band's empty sentence speaks for this section, so it stays away.
  $("team-hires").classList.toggle("hidden", !showsHireSection(team));
  $("team-hires-body").replaceChildren(...bodyBlocks());
  if ($("hire-sheet").open && team.catalog) renderHireSheet(team);
}

async function changed() {
  await refreshTeam();
  afterChange();
}

// `onChange` runs after each change of the team, so the header of Equipo can follow.
export function installTeam(onChange) {
  afterChange = onChange;
  renderLead();
  installHireDialogs(changed);
  installHireSheet(changed);
  $("btn-hire").addEventListener("click", () => {
    renderHireSheet(team);
    $("hire-sheet").showModal();
  });
}
