# Excubia: diseño (borrador 1, 2026-12-12)

## Qué es
Un agente principal que trabaja en tu PC, en las carpetas que tú le permites, y que manejas desde el escritorio o desde el móvil. Cuando necesita algo de ti (un permiso, una credencial, una decisión), te avisa en el móvil y tú respondes allí sin tener que volver al PC.

**Por qué rehacerlo:** el Excubia anterior (`excubia-old`) repartía todo el trabajo en un organigrama: Alfred → un lead → 43 especialistas fijos. En el viaje del 8 de diciembre, una tarea de un minuto tardó 30 en fallar. En la prueba en VM, el equipo entregó con 64 de 64 tests fallando. Las causas están en `excubia-old/.lead/AUDITORIA-HARNESS-2026-12-12.md`.

## Principios
1. **Un agente que hace el trabajo él mismo.** Lee, edita, ejecuta comandos y prueba dentro de la carpeta permitida. Los oficios (PDF, Android, base de datos…) son skills que carga cuando le hacen falta, no personajes. Lanzar un subagente es una opción para trabajo paralelo largo, nunca un paso obligatorio.
2. **El límite son las carpetas, no cada comando.** Tú concedes una carpeta una vez. Dentro de ella trabaja sin pedir permiso para lo normal. Solo pide permiso para lo que es destructivo, sale fuera o es irreversible.
3. **Si no puede seguir, lo dice.** Una herramienta `problema.avisar` («me falta acceso, una credencial o un archivo») y los errores del motor con nombre propio: cuota agotada, proveedor caído, sin sesión. Nunca «terminó sin responder».
4. **«Hecho» se comprueba.** Al cerrar una tarea, Excubia ejecuta las pruebas del proyecto y muestra el resultado. No hay revisores intermedios: hay una sola comprobación al final.
5. **Lo que exige estar en el PC se sabe desde el principio.** Si un paso necesita el navegador del PC, se avisa antes de empezar, no después de que caduque.

## Arquitectura
```
Móvil (Flutter, de excubia-old)  ──canal cifrado──┐
                                                  ▼
Escritorio: Tauri 2 ── núcleo Rust ── sidecar Node ── Claude Agent SDK ── Claude
             │ (React UI)   │ emparejado, carpetas,      │ bucle del agente, skills,
             │              │ aprobaciones, avisos, BD   │ sesiones, permisos (canUseTool)
```
- **Motor: Claude Agent SDK (TypeScript) en un sidecar.** Ya trae el bucle, las herramientas de archivos y shell, las skills (`settingSources`), la reanudación de sesiones (`resume`) y un punto de control de permisos (`canUseTool`, que propone reglas permanentes). No volvemos a escribir un harness propio en Rust.
- **Núcleo Rust (Tauri):** emparejado del móvil con claves de hardware, almacén de aprobaciones, carpetas concedidas, avisos y la base de datos local. Se reutiliza, copiándolo a mano, lo probado de `excubia-old`.
- **Móvil:** se reutiliza la app Flutter de `excubia-old` (emparejado, chat, tarjeta de aprobación), adaptada a un solo agente.
- **Otros motores** (opencode con modelos gratuitos, Codex): después, detrás de una interfaz `Motor` mínima. No entran en la primera versión.

## Permisos
| Acción | Qué pasa |
|---|---|
| Leer, editar, crear archivos dentro de la carpeta concedida | Sin preguntar |
| Compilar, ejecutar pruebas, instalar dependencias del proyecto | Sin preguntar |
| Cualquier cosa fuera de las carpetas concedidas | Tarjeta |
| Borrar en masa, `git push`, `--force`, publicar, enviar correo | Tarjeta |
| Instalar programas en el sistema, tocar credenciales | Tarjeta |
| Con «permitir siempre en este proyecto» | Regla guardada; no vuelve a preguntar |

- **Concesión de carpeta:** el usuario la elige en el escritorio o en el móvil. Se mantienen las defensas contra symlinks y `..` del viejo.
- **El agente corre como tu usuario**, no en un asiento aislado. Por eso funcionan tu `gh`, tu `git` y tus herramientas, y por eso el límite real son las carpetas y las tarjetas. Es un cambio consciente respecto a `excubia-old`: se pierde el aislamiento a cambio de que el agente pueda trabajar de verdad.
- **Ningún secreto pasa por el chat ni por los avisos.**

## Interfaz
**Stack:** React + Tailwind + shadcn/ui, con Motion y 2 o 3 piezas de Magic UI.

**Estilo Comic como tema de shadcn:**
- Las variables por papel de `excubia-old/desktop/ui/comic.css` (`--hot`, `--deep`, `--pale`, sombra dura, trama de puntos, inclinación de -8°, letra Dela Gothic One) se vuelven variables de shadcn más dos variantes: la «losa» inclinada y la cabecera con trama.
- **Comic en el marco y en los momentos clave:** navegación, cabeceras, tarjeta de aprobación, «terminado» o «falló» y el aviso de cuota.
- **Sobrio donde se lee:** el hilo del chat, los registros, los diffs y el código, en monoespaciada y sin inclinar. El texto nunca se inclina.

**Animación solo para el estado del agente:** brillo en «pensando», un borde que recorre la tarjeta mientras corre una herramienta y la entrada de lo que llega en streaming. Se respeta «reducir movimiento».

**Paletas:** se empieza con Comic oscuro (rojo, negro y blanco de la maqueta) y Comic claro. Salen de un solo `tokens.json`, que genera las variables CSS del escritorio y el `palette_colors.dart` del móvil.

**Pantallas de la v1:**
1. Conversación con el agente: hilo, herramientas en curso y diffs plegables.
2. Bandeja de aprobaciones.
3. Carpetas concedidas y reglas guardadas.
4. Avisos del sistema.
5. Emparejar móvil.

## Fuera de la v1
- Organigrama, personajes y contratación de especialistas.
- Agenda, correo y contactos del viejo.
- Varios motores y las 5 paletas restantes.
- Instalador firmado: llega cuando las tareas de prueba pasen.

## Decisiones abiertas
1. **Cómo se identifica el motor ante Claude:** clave de API o `ant auth login` (Claude Console). La suscripción de claude.ai no es la vía prevista para una app propia, así que hay que confirmarlo antes de publicar nada.
2. **Dónde vive el canal con el móvil cuando el PC está fuera de casa:** el del viejo, o uno nuevo. Se decide al reutilizar el emparejado.

## Cómo sabremos que es mejor
Con las tareas de `evals/TAREAS.md`. Cada cambio grande se mide contra ellas, comparando con lo que hizo `excubia-old` y con Claude Code usado directamente, que es el techo.
