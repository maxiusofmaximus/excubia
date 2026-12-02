// The look at this PC's programs: once the local host is up, before the person writes anything, and
// again when they say they installed one. The banner itself is painted by chatheader.js.
import { app, invoke, toast } from "./core.js";
import { t } from "./i18n.js";
import { engine } from "./engine-state.js";
import { recheckResult } from "./engine-check-model.js";
import { renderBanner } from "./chatheader.js";

function local() {
  return Boolean(app.boot && app.boot.mode === "local");
}

// One look. `refresh` also asks the app to see the programs installed since it opened and, if there
// is one now, to start the local host again so Alfred's seat uses it.
export async function checkEngine({ refresh = false } = {}) {
  if (!local() || engine.busy) return;
  engine.busy = true;
  renderBanner();
  let answer = null;
  try {
    answer = await invoke("engine_check", { refresh });
    engine.check = answer;
  } catch {
    // A host that is still starting answers nothing: the next «ready» event looks again.
  }
  engine.busy = false;
  renderBanner();
  if (refresh) toast(t(recheckResult(answer)));
}

export function openEngineLink(url) {
  invoke("open_link", { url }).catch(() => {});
}
