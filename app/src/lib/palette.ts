// Paletas de Excubia (design/tokens.json). La elegida se guarda en este PC y se aplica al arrancar.
export const PALETTES = [
  { id: "noche", name: "Noche", dark: true, swatch: ["#0b1426", "#101b33", "#f2a93b", "#efe6d2"] },
  { id: "telon", name: "Telón", dark: true, swatch: ["#0a0a0c", "#131316", "#e60012", "#ffffff"] },
  { id: "telon-claro", name: "Telón claro", dark: false, swatch: ["#fbfaf7", "#ffffff", "#e60012", "#0a0a0c"] },
] as const;

export type PaletteId = (typeof PALETTES)[number]["id"];
const KEY = "excubia.paleta";

export function currentPalette(): PaletteId {
  const saved = localStorage.getItem(KEY);
  return (PALETTES.find((p) => p.id === saved)?.id ?? "noche") as PaletteId;
}

export function applyPalette(id: PaletteId): void {
  const p = PALETTES.find((x) => x.id === id) ?? PALETTES[0];
  document.documentElement.dataset.palette = p.id;
  document.documentElement.classList.toggle("dark", p.dark);
  localStorage.setItem(KEY, p.id);
}
