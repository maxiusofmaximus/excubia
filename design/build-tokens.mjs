// Genera las variables CSS (shadcn + Comic) desde design/tokens.json.
import { readFileSync, writeFileSync } from "node:fs";

const here = new URL(".", import.meta.url);
const { palettes } = JSON.parse(readFileSync(new URL("tokens.json", here), "utf8"));

const toShadcn = (p) => ({
  background: p.bg, foreground: p.text,
  card: p.surface, "card-foreground": p.text,
  popover: p.raised, "popover-foreground": p.text,
  primary: p.accent, "primary-foreground": p.onAccent,
  secondary: p.raised, "secondary-foreground": p.text,
  muted: p.raised, "muted-foreground": p.muted,
  accent: p.raised2, "accent-foreground": p.text,
  destructive: p.danger,
  border: p.line, input: p.line, ring: p.accent,
  // Comic y estados del agente
  "accent-text": p.accentText, "line-strong": p.lineStrong,
  hard: p.hard, dot: p.dot, band: p.band, pale: p.pale, "on-pale": p.onPale,
  "state-blocked": p.blocked, "state-working": p.working, "state-done": p.done, "state-idle": p.idle,
});

let css = "/* Generado por design/build-tokens.mjs desde design/tokens.json. No editar a mano. */\n";
for (const [id, p] of Object.entries(palettes)) {
  const vars = Object.entries(toShadcn(p)).map(([k, v]) => `  --${k}: ${v};`).join("\n");
  css += `\n[data-palette="${id}"] {\n  color-scheme: ${p.scheme};\n${vars}\n}\n`;
}
writeFileSync(new URL("../app/src/styles/tokens.css", here), css);
console.log(`tokens.css: ${Object.keys(palettes).length} paletas`);
