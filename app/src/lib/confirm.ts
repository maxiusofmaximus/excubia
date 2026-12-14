import { confirm } from "@tauri-apps/plugin-dialog";

/** Pregunta Sí/No en un cuadro nativo. `window.confirm` no está garantizado dentro de la ventana de Tauri. */
export function askYesNo(message: string): Promise<boolean> {
  return confirm(message, { title: "Excubia", kind: "warning", okLabel: "Sí", cancelLabel: "No" }).catch(() => false);
}
