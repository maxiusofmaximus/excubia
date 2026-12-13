# Reglas de trabajo autónomo de Excubia (borrador, 2026-12-13)

Para que un proyecto avance con varios motores (Claude, ChatGPT, Gemini, Opencode, modelos locales…) **sin quitar a la persona de en medio**: los motores aportan perspectiva y trabajo; la persona marca el rumbo. Como hace un buen colaborador, Alfred no se deja llevar de la nariz: toma la opinión de la persona para guiar el proyecto hacia su idea original, y dice cuándo una petición la contradice.

## De dónde salen

- **HydraFusion** ([AICPS/hydrafusion](https://github.com/AICPS/hydrafusion), UC Irvine, ICCPS 2022). No es de Microsoft ni de modelos de lenguaje: es percepción para coches autónomos. Su idea sí sirve: una **puerta según el contexto** decide qué ramas (sensores) se activan, y un bloque **fusiona** lo que aportan. En Excubia: según la tarea, se activan unos motores u otros y se combinan sus resultados.
- **Magentic-One** (Microsoft Research, [arXiv 2411.04468](https://arxiv.org/abs/2411.04468); hoy en [Agent Framework](https://learn.microsoft.com/en-us/agent-framework/workflows/orchestrations/magentic)): un orquestador con un **registro de la tarea** (hechos, suposiciones, plan) y un **registro de avance**; si el progreso se atasca varios pasos, **replanifica**.
- **RouteLLM** ([arXiv 2406.18665](https://arxiv.org/abs/2406.18665)): mandar lo fácil a un modelo barato y lo difícil a uno fuerte ahorra mucho sin perder calidad.
- **Sesgo del juez**: un modelo tiende a aprobar el texto de su propia familia ([resumen](https://towardsdatascience.com/the-llm-judge-that-kept-agreeing-with-itself/)); un jurado de familias distintas lo reduce, pero no lo elimina. Y un juez de IA no es un oráculo: hacen falta **comprobaciones deterministas** al lado ([arXiv 2609.02246](https://arxiv.org/pdf/2609.02246)).

## Las reglas

1. **La brújula es la persona.** Cada proyecto guarda su **objetivo con las palabras de la persona** y sus decisiones anteriores. Todo motor las recibe; quien responde por la persona debe **citar** en qué se basa.
2. **Registro del proyecto** (como Magentic-One): *hechos* comprobados, *suposiciones* por confirmar, *plan* y *avance*. Visible en el tablero. Si un paso se repite sin avanzar (por defecto, 3 veces), se **replanifica** o se pregunta.
3. **Copiloto de otra familia.** Quien revisa o responde por la persona no es de la misma familia que quien hizo el trabajo (Claude hace → ChatGPT o Gemini revisa, y al revés).
4. **Perspectiva, no obediencia.** Si lo que pide la persona choca con su propio objetivo, con una regla o con lo que muestran las pruebas, el agente lo dice con una alternativa concreta. La persona decide.
5. **Cuándo responde el copiloto por la persona:** solo si (a) puede citar algo que ella dijo que lo resuelve, (b) no es una acción reservada y (c) es reversible. Queda anotado con **Deshacer**. Si duda, pregunta.
6. **Acciones reservadas, siempre de la persona:** subir, publicar, desplegar, escribir en remoto, datos reales, dinero, borrar, credenciales. Ningún motor ni copiloto las aprueba.
7. **Investigar cuando no se sabe qué se quiere.** Ante una decisión abierta, buscar **casos parecidos y fuentes** (mínimo tres, contrastadas), resumir pros, contras y qué eligieron otros, y con eso proponer o preguntar mejor. Las fuentes van adjuntas.
8. **Puerta por contexto** (como HydraFusion): cada tipo de tarea activa los motores que le convienen:
   - *Planificar o decidir* → motor fuerte + revisión de otra familia.
   - *Implementar* → el motor del proyecto.
   - *Tareas mecánicas, resúmenes, clasificar, buscar en el código* → modelo barato o **local**.
   - *Investigar* → el motor con mejor búsqueda.
   - *Revisar* → otra familia.
9. **Empezar barato, escalar si hace falta** (como RouteLLM): una tarea empieza en el motor más barato que la puede hacer; si falla la comprobación o la confianza es baja, sube a uno más fuerte.
10. **La verdad la ponen las comprobaciones, no los jueces:** pruebas del proyecto, compilación, reglas «Nunca», política de permisos. Un voto de modelos nunca sustituye a una prueba que falla.
11. **Modelos locales:** contexto corto y uso de herramientas más débil. Se les dan **tareas acotadas con salida estructurada** que Excubia verifica; nunca son el único juez ni deciden acciones reservadas. Sirven para lo privado (no sale del PC) y lo barato.
12. **Medir, no suponer.** Excubia anota qué motor hizo qué tarea, si la comprobación pasó y cuánto costó. Con eso, la puerta del punto 8 se ajusta con datos de este PC y no con la fama de cada modelo.
13. **Una pregunta cada vez**, la más importante primero (ya en Excubia 3.2).

## Perfiles de motor (punto de partida, se ajusta con la medición del punto 12)

| Motor | Para qué empezar a usarlo |
|---|---|
| Claude (Opus/Sonnet) | Trabajo largo en el código, planificar, criterio propio frente a la persona. |
| ChatGPT (Codex) | Implementar y revisar; buena alternativa de otra familia para revisar a Claude. |
| Gemini (Antigravity) | Investigar con búsqueda; contexto muy largo; revisar a Claude o a ChatGPT. |
| Opencode (gratuitos, Nvidia…) | Tareas mecánicas y baratas; segunda opinión rápida. |
| Locales | Resúmenes, clasificar, buscar; lo que no debe salir del PC. |

Estos perfiles son **hipótesis**: las capacidades cambian con cada versión, así que manda la medición.

## Revisor previo: los errores que se evitan antes de cometerlos

Errores reales de esta sesión (lead-proyectos, 2026-12-12/13) y la pregunta que, hecha **antes** de actuar, los habría evitado:

| Error | Qué pasó | La pregunta del revisor |
|---|---|---|
| Leer un archivo de configuración entero | Al buscar ajustes de Antigravity leí `~/.gemini/settings.json` y salió una clave de Context7 (hubo que rotarla). | «Ese archivo puede guardar claves: ¿no basta con leer los nombres de los campos?» |
| Conceder la carpeta equivocada | Al automatizar el diálogo de carpetas acepté sin comprobar y se concedió `OneDrive\Documentos`. | «¿Has comprobado qué ruta está escrita antes de pulsar Seleccionar?» |
| Un reemplazo masivo que rompe su propia definición | `send(` → `emit(` convirtió `emit` en una llamada a sí mismo. | «¿El patrón también toca la línea que lo define?» |
| Un reemplazo de texto con caracteres especiales | En JavaScript, `$'` en el texto de reemplazo duplicó trozos de `session.dart`. | «¿El texto nuevo tiene `$`? Usa un reemplazo literal.» |
| Dar un script sin haberlo probado entero | `firmar-apk.ps1` llamaba a `bash`, que en Windows abrió WSL. | «¿Lo has ejecutado de principio a fin en este PC antes de pedírselo a la persona?» |
| Suponer que todo pasaba por la política | El motor aprobaba lecturas dentro de la carpeta sin consultar a Excubia; el señuelo se leyó. | «¿Hay alguna herramienta que el motor apruebe por su cuenta?» |
| Preguntar lo ya decidido o lo prohibido | Alfred registró 8 decisiones, una contraria a la regla del respaldo y otra ya aceptada. | «¿Esta pregunta contradice una regla o algo ya decidido en las notas?» |
| Decidir el diseño por la persona | Hice que PC y móvil compartieran una sola vista sin preguntar. | «¿Hay otra forma razonable de hacerlo que la persona preferiría? Pregunta.» |
| Pulsar por nombre sin mirar | Un clic automático acertó en el botón de carpeta de la cabecera, que se llamaba igual que el proyecto. | «¿Hay más de un elemento con ese nombre?» |
| Formato sin leer | El índice del boceto no llevaba `"v": 3`. | «¿Has leído el formato completo antes de escribir?» |

De ahí salen dos reglas más:

14. **Revisor previo.** Antes de un paso con efecto (escribir fuera, conceder, publicar, borrar, cambiar muchos archivos de golpe, leer configuración que puede tener claves, pedirle algo a la persona), un segundo motor, **de otra familia** y barato o local, revisa el plan con una lista corta: ¿hay secretos?, ¿es reversible?, ¿se ha comprobado el valor exacto?, ¿se ha probado?, ¿contradice una regla o algo ya decidido? Si ve un problema, lo dice antes de que pase. No decide: avisa.
15. **Lo aprendido se queda.** Cada error que se detecta (por una prueba, por la persona o por el revisor) se apunta en las notas del proyecto como una pregunta más de la lista del revisor. Así el mismo error no se repite, y la lista crece con la experiencia de **este** PC y **estos** proyectos.
