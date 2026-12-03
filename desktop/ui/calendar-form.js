// The panel of «Calendario»: one event read, edited or created. Times are shown and typed
// in the company's zone; the host turns them into instants. Delete asks first and stays
// off, with its reason, when the device lacks APPROVE.

import { t } from "./i18n.js";
import { $, invoke } from "./core.js";
import { element } from "./chatdom.js";
import {
  actionRow,
  approveReason,
  button,
  closeOnEscape,
  deleteAction,
  deleteConfirm,
  detailLine,
  emptyPanel,
  field,
  fillPanel,
  notice,
  panelParts,
  removeRow,
  reportWrite,
} from "./agenda-ui.js";
import {
  calendarErrorText,
  deleteQuestion,
  eventProblem,
  formValues,
  joinDateTime,
  reminderChoices,
  reminderFromSelect,
  reminderLabel,
  splitDateTime,
  whenText,
  yearJustCompleted,
} from "./calendar-model.js";
import { ruleText } from "./calendar-recurrence-model.js";
import { recurrenceBlock } from "./calendar-recurrence.js";

// The whole-day switch shows or hides the time of both edges. A day that turns timed gets 09:00
// when it has no time yet, the hour the form always offered.
function retype(fields, allDay) {
  for (const entry of [fields.start, fields.end]) entry.setAllDay(allDay);
}

// One edge of the event (start or end): a day, and for a timed event a time in its own input. The
// day moves on to the time by itself once its year has four digits, so «15122026» then «1000» fills
// the edge right (sandbox run of alpha.15, I-02). `value` reads as the host expects it: «YYYY-MM-DD»
// for a whole day, «YYYY-MM-DDTHH:mm» for a timed edge, «» while either part is missing.
function edgeField({ id, label, value, allDay }) {
  const stored = splitDateTime(value);
  const date = element("input");
  date.type = "date";
  date.id = id;
  date.value = stored.date;
  date.autocomplete = "off";

  const time = element("input");
  time.type = "time";
  time.id = `${id}-time`;
  time.value = stored.time;
  time.hidden = allDay;
  time.setAttribute("aria-label", `${t("calendarform.time")} · ${label}`);

  const caption = element("label", "agenda-label", label);
  caption.htmlFor = id;
  const row = element("div", "agenda-datetime");
  row.append(date, time);
  const error = element("p", "agenda-error");
  error.id = `${id}-error`;
  error.hidden = true;
  date.setAttribute("aria-describedby", error.id);

  const node = element("div", "agenda-field");
  node.append(caption, row, error);

  let whole = allDay;
  let previous = date.value;
  date.addEventListener("input", () => {
    const completed = yearJustCompleted(previous, date.value);
    previous = date.value;
    if (completed && !whole) time.focus();
  });

  return {
    node,
    control: date,
    get value() {
      return whole ? date.value : joinDateTime(date.value, time.value);
    },
    setAllDay(on) {
      whole = on;
      time.hidden = on;
      if (!on && date.value && !time.value) time.value = "09:00";
    },
    setError(text) {
      error.textContent = text || "";
      error.hidden = !text;
      date.setAttribute("aria-invalid", text ? "true" : "false");
    },
  };
}

function reminderSelect(current) {
  const select = element("select", "agenda-select");
  select.id = "calendar-reminder";
  for (const choice of reminderChoices(current)) {
    const option = element("option", null, choice.label);
    option.value = choice.minutes === null ? "" : String(choice.minutes);
    select.append(option);
  }
  select.value = current === null ? "" : String(current);
  return select;
}

// The inputs of the form, their captions in reading order, and the controls a save reads.
function formControls(event, schedule) {
  const fields = {
    title: field({ id: "calendar-title", label: t("schedule.title_label"), value: event?.title || "" }),
    start: edgeField({
      id: "calendar-start",
      label: t("calendarform.start"),
      value: schedule.start,
      allDay: schedule.allDay,
    }),
    end: edgeField({
      id: "calendar-end",
      label: t("calendarform.end"),
      value: schedule.end,
      allDay: schedule.allDay,
    }),
    location: field({ id: "calendar-location", label: t("calendarform.place"), value: event?.location || "" }),
    notes: field({ id: "calendar-notes", label: t("calendarform.notes"), value: event?.notes || "", multiline: true, rows: 4 }),
  };
  fields.recurrence = recurrenceBlock({ rule: event?.recurrence ?? null, startOf: () => fields.start.value });
  const allDay = element("input");
  allDay.type = "checkbox";
  allDay.id = "calendar-allday";
  allDay.checked = schedule.allDay;
  allDay.addEventListener("change", () => retype(fields, allDay.checked));
  const allDayLabel = element("label", "agenda-check");
  allDayLabel.htmlFor = allDay.id;
  allDayLabel.append(allDay, t("calendarform.all_day"));

  const reminder = reminderSelect(event?.reminder_minutes ?? null);
  const reminderCaption = element("label", "agenda-label", t("calendarform.reminder"));
  reminderCaption.htmlFor = reminder.id;
  const reminderBox = element("div", "agenda-field");
  reminderBox.append(reminderCaption, reminder);

  const nodes = [
    fields.title.node,
    allDayLabel,
    fields.start.node,
    fields.end.node,
    fields.location.node,
    reminderBox,
    fields.recurrence.node,
    fields.notes.node,
  ];
  return { fields, allDay, reminder, nodes };
}

export function createEventPanel({ onSaved, onDeleted, onClosed }) {
  const parts = panelParts("calendar");
  let zone = null;

  function close() {
    emptyPanel(parts);
    onClosed();
  }

  function show(event, companyZone = zone) {
    zone = companyZone;
    const edit = button(t("mail.edit"), "btn secondary btn-small", () => editEvent(event));
    const notes = event.notes ? [element("p", "agenda-notes", event.notes)] : [];
    const repeats = event.recurrence ? [detailLine(t("calendarform.repeats"), ruleText(event.recurrence))] : [];
    fillPanel(parts, event.title, [
      detailLine(t("calendarform.when"), whenText(event, zone)),
      ...repeats,
      ...(event.location ? [detailLine(t("calendarform.place"), event.location)] : []),
      detailLine(t("calendarform.reminder"), reminderLabel(event.reminder_minutes)),
      ...notes,
      actionRow(edit, deleteAction(() => showDelete(event))),
      approveReason(),
    ]);
    edit.focus();
  }

  // An occurrence of a series edits the series: its start is the series', not the occurrence's.
  async function editEvent(event) {
    if (!event.recurring) return showForm(event);
    try {
      showForm(await invoke("calendar_get", { id: event.id }));
    } catch (failure) {
      const back = button(t("common.back"), "btn ghost btn-small", () => show(event));
      fillPanel(parts, event.title, [notice(calendarErrorText(failure)), actionRow(back)]);
    }
  }

  function showNew(companyZone) {
    zone = companyZone;
    showForm(null);
  }

  function showForm(event) {
    const schedule = event ? formValues(event, zone) : { allDay: false, start: "", end: "" };
    const form = formControls(event, schedule);
    const problem = notice("");
    const save = button(event ? t("common.save") : t("calendarform.create"), "btn primary btn-small", () =>
      submit(event, form, problem, save),
    );
    const cancel = button(t("common.cancel"), "btn ghost btn-small", () => (event ? show(event) : close()));
    fillPanel(parts, event ? t("calendarform.edit_heading") : t("calendar.new"), [...form.nodes, problem, actionRow(cancel, save)]);
    form.fields.title.control.focus();
  }

  async function submit(event, form, problem, save) {
    const repeat = form.fields.recurrence.read();
    const draft = {
      title: form.fields.title.control.value.trim(),
      start: form.fields.start.value,
      end: form.fields.end.value || null,
      all_day: form.allDay.checked,
      location: form.fields.location.control.value.trim(),
      notes: form.fields.notes.control.value.trim(),
      reminder_minutes: reminderFromSelect(form.reminder.value),
      recurrence: repeat.rule ?? null,
    };
    const check = repeat.problem ? { field: "recurrence", message: repeat.problem } : eventProblem(draft);
    Object.values(form.fields).forEach((entry) => entry.setError(""));
    if (check) {
      form.fields[check.field].setError(check.message);
      return;
    }
    save.disabled = true;
    try {
      const saved = event
        ? await invoke("calendar_update", { id: event.id, draft })
        : await invoke("calendar_create", { draft });
      onSaved(saved);
      show(saved);
    } catch (failure) {
      save.disabled = false;
      reportWrite(failure, { fields: form.fields, problem, permission: "RESPOND", words: calendarErrorText });
    }
  }

  function showDelete(event) {
    const confirm = deleteConfirm({
      question: deleteQuestion(event),
      onConfirm: (problem) =>
        removeRow({
          command: "calendar_delete",
          id: event.id,
          problem,
          onDone: () => {
            onDeleted(event.id);
            close();
          },
          onDenied: () => show(event),
        }),
      onCancel: () => show(event),
    });
    fillPanel(parts, t("calendarform.delete_heading", { title: event.title }), [confirm.node]);
  }

  $("calendar-panel-close").addEventListener("click", close);
  closeOnEscape("view-calendar", parts, close);

  return { show, showNew, close };
}
