// What the last look at this PC's programs found. It lives apart from the banner and from the check
// that fills it, so the header can read it without importing the code that repaints the header.

export const engine = {
  // The host's answer (`engine_check`), or null until it has answered once.
  check: null,
  // True while «Comprobar de nuevo» waits for the host.
  busy: false,
};
