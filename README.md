# Excubia

Un agente principal que trabaja en tu PC, en las carpetas que tú le concedes, y que manejas desde el escritorio o el móvil.

- Diseño: [`docs/DISENO.md`](docs/DISENO.md)
- Tareas de prueba: [`evals/TAREAS.md`](evals/TAREAS.md)

## Estructura
- `app/`: escritorio (Tauri 2 + React + Tailwind + shadcn/ui, tema Comic).
- `agent/`: el agente, un proceso que habla con la app por stdin/stdout. Motores: Claude, ChatGPT (Codex), Opencode y Antigravity.
- `core/`: núcleo en Rust; conecta el PC con el móvil.
- `mobile/`: Excubia móvil (Flutter, Android).
- `verificacion/`: modelos TLA-ts de las conversaciones, el hub y los recordatorios.
- `design/`: `tokens.json`, la única fuente de colores; `node design/build-tokens.mjs` regenera el CSS.

## Desarrollo
```bash
cd agent && pnpm install && pnpm test
cd app && pnpm install && pnpm test && pnpm tauri dev
```
Los motores se instalan y conectan desde Ajustes › Motores.

## Licencia
Excubia es software comercial propietario. El código está a la vista, pero no es de código abierto: todos los derechos reservados.
