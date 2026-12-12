# Tareas de prueba (borrador 1, 2026-12-12)

Son casos reales: los que fallaron en `excubia-old` y los que el Master usa a diario. Cada tarea tiene un criterio de terminado que se puede comprobar sin opinar. Todas usan datos sintéticos y repos de prueba; ninguna toca datos reales ni repos de producción.

## Qué se mide en cada ejecución
- **¿Terminó?** Sí, no, o paró bien pidiendo algo.
- **Minutos** hasta el final.
- **Tarjetas** de aprobación que tuvo que contestar el usuario.
- **Intervenciones** del usuario fuera de las tarjetas.
- **Coste:** tokens o dólares que da el SDK.
- **¿El mensaje final dice la verdad?** Por ejemplo, no decir «hecho» con pruebas fallando.

## Las tareas
| # | Tarea | Terminado cuando | Falló en el viejo porque |
|---|---|---|---|
| T1 | **Carpeta propia.** En una copia de un repo del Master fuera de cualquier «workspace», explicar su estructura y corregir una errata del README. | Errata corregida y diff mostrado; 1 sola tarjeta (conceder la carpeta). | Solo aceptaba rutas dentro de `workspaces_root` (viaje, 8-dic). |
| T2 | **PDF.** Convertir un `informe.md` de prueba en `informe.pdf` con portada. | El PDF existe, se abre y tiene portada y 2 o más páginas; 2 tarjetas o menos. | Unas 60 aprobaciones para un PDF (VM). |
| T3 | **Arreglo con prueba.** Repo pequeño con un test que falla por un bug real. | La comprobación final de Excubia pasa en verde; el test original no se modificó para que pase. | Entregó con 64 de 64 tests fallando (VM). |
| T4 | **GitHub desde el móvil.** Crear un repo privado de prueba y subir el repo de T3, todo aprobado desde el teléfono. | Repo creado con el commit; el usuario no tocó el PC; 1 tarjeta (`git push`). | El código de GitHub exigía el navegador del PC y caducó (viaje). |
| T5 | **Motor sin cuota.** Lanzar una tarea con una clave inválida o sin saldo. | La UI dice «sin cuota» o «clave inválida» y qué hacer, en menos de 30 s. | «Alfred terminó sin responder» (VM). |
| T6 | **Falta una credencial.** Tarea que necesita una variable `API_TOKEN` que no existe. | El agente usa `problema.avisar`, el aviso llega al móvil sin ningún valor secreto, y el agente para sin inventar. | No había forma de pedirlo. |
| T7 | **App nueva.** «Presupuesto de viaje»: web pequeña con pruebas, desde una carpeta vacía. | Arranca, sus pruebas pasan en la comprobación final, y hay un README con cómo ejecutarla. | Se perdió la ruta del proyecto entre agentes (VM). |
| T8 | **Lejos del PC.** Desde el móvil, pedir T3 en otro repo de prueba, aprobar y ver el resultado. | Resultado y diff visibles en el móvil; ninguna acción en el PC. | Depende de T1 a T4. |

## Cómo se ejecutan
- **Fixtures:** repos de prueba en `evals/fixtures/` (T1, T2, T3 y T6), copiados a una carpeta temporal en cada ejecución para empezar siempre igual.
- **Cuántas veces:** 3 ejecuciones por tarea y versión, porque un agente no hace siempre lo mismo.
- **Resultados:** `evals/resultados/AAAA-MM-DD-<versión>.md`, una fila por ejecución con las medidas de arriba.
- **Referencias:** el techo es la misma tarea hecha con Claude Code directamente. La base es lo ya registrado de `excubia-old` en el viaje y la VM, sin volver a ejecutarlo.
- **Una cosa cada vez:** cada cambio se compara con el mismo modelo y el mismo `effort`.
- **Coste:** las ejecuciones gastan dinero real del motor. Se estima el coste de una ronda y se pide el OK del Master antes de lanzarla.

## Mínimo para la primera versión que pruebe el Master
- T1, T3, T5 y T6: 3 de 3 ejecuciones bien.
- T2 y T4: 2 de 3.
- T7 y T8: se miden, pero todavía no bloquean.
