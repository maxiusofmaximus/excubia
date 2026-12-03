// «Alfred todavía no puede trabajar»: the rules that need no DOM, so tooling/engine-check-model.test.mjs
// can run them. The host says whether a program that can answer Alfred is installed on this PC
// (`engine_check`); this decides what the first screen tells a user who has none.

// The official pages where a person gets each program. They are fixed here: nothing the host or a
// reply sends can choose where the button goes.
export const ENGINE_LINKS = Object.freeze({
  claude: "https://claude.com/product/claude-code",
  // The Desktop section of the install docs: the Windows download that also carries the program Alfred needs.
  opencode: "https://opencode.ai/docs#desktop",
});

// What the banner says, or null when there is nothing to say: the PC is not the one the app runs
// (the owner of another PC installs there), the check has not answered, or Alfred can already work.
export function engineNotice(check, { local = true } = {}) {
  if (!local || !check || check.available) return null;
  if (check.companionMissing) {
    // A broken install is not something to download: the way out is to install Excubia again.
    return { kind: "broken", text: "engine.broken", links: [] };
  }
  const outdated = Array.isArray(check.outdated) && check.outdated.length > 0;
  return {
    kind: outdated ? "outdated" : "missing",
    text: outdated ? "engine.outdated" : "engine.missing",
    links: [
      { label: "engine.get_claude", url: ENGINE_LINKS.claude },
      { label: "engine.get_opencode", url: ENGINE_LINKS.opencode },
    ],
  };
}

// The sentence for the result of «Comprobar de nuevo»: it is the answer the person waited for.
export function recheckResult(check) {
  if (!check) return "engine.check_failed";
  return check.available ? "engine.ready" : "engine.still_missing";
}
