# Excubia

Un agente principal que trabaja en tu PC, en las carpetas que tú le concedes, y que manejas desde el escritorio o el móvil.

- Diseño: [`docs/DISENO.md`](docs/DISENO.md)
- Tareas de prueba: [`evals/TAREAS.md`](evals/TAREAS.md)

## Estructura
- `app/`: escritorio (Tauri 2 + React + Tailwind + shadcn/ui, tema Comic).
- `agent/`: el agente (Claude Agent SDK), un proceso que habla con la app por stdin/stdout.
- `design/`: `tokens.json`, la única fuente de colores; `node design/build-tokens.mjs` regenera el CSS.

## Desarrollo
```bash
cd agent && pnpm install && pnpm test
cd app && pnpm install && pnpm test && pnpm tauri dev
```
El motor necesita credenciales de Claude: `ant auth login` (o `ANTHROPIC_API_KEY`).
