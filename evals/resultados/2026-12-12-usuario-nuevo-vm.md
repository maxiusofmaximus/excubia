# Prueba de usuario nuevo en la VM limpia · 2026-12-12

**Entorno:** VM Hyper-V `excubia-limpio` restaurada al punto «cero» (Windows 11 limpio, usuario `Probador`, sin cuenta de Claude). Instalador `Excubia_0.1.0_x64-setup.exe` (156 MB, commit 68bb7ab) copiado al escritorio y manejado como un usuario, con teclado y ratón por Hyper-V.

| Paso | Resultado |
|---|---|
| Abrir el instalador | Tarda más de 1 minuto en mostrar la primera ventana (comprueba los 156 MB). |
| Asistente en español, opciones por defecto | Bien. |
| Instalación | Bien, en unos 10 minutos en esta VM lenta. Instala el agente (112 MB), el motor (295 MB) y **WebView2 152.0 automáticamente**, que era lo que bloqueaba al viejo. |
| Abrir Excubia | Se abre con el tema Comic Noche y Alfred. |
| Elegir carpeta (Documents) y enviar una sugerencia | Tarjeta de conceder la carpeta; al permitir: «FALLÓ», cara de error y «El motor no tiene sesión iniciada». No hay fallo silencioso. |

**Hallazgos:**
- **ALTO:** Windows pedía permiso de red **pública y privada** nada más abrir la app, aunque no hubiera móvil. Si nadie responde, se crean reglas de bloqueo (pasó en el PC del Master). **Arreglado:** el servidor del móvil solo arranca si ya hay un móvil emparejado o al pulsar «Emparejar un móvil», y ese botón espera a que se conceda la regla de red privada.
- **ALTO:** sin sesión de Claude, la indicación («ejecuta `ant auth login` o configura ANTHROPIC_API_KEY») no le sirve a un usuario nuevo, y menciona un botón «Reintentar» que no existe. **Pendiente:** un flujo «Conectar con Claude» dentro de la app.
- **MEDIO:** la ventana (1200×780) era más alta que una pantalla de 768 y el cuadro de escribir quedaba cortado. **Arreglado:** 1100×700, con mínimo de 860×560.
- **MEDIO:** el instalador tarda en aparecer; un usuario puede abrirlo varias veces, y dos copias a la vez chocan («Error abriendo archivo para escritura»). **Pendiente:** reducir el tamaño o avisar.
- **Del entorno, no del producto:** la imagen de la VM a veces no se refresca, y PowerShell Direct solo funciona tras reiniciar la VM.

## Segunda ronda (instalador de 45 MB, commits 93026e7 y 743079d)
| Paso | Resultado |
|---|---|
| Abrir el instalador | 6,1 s la primera vez en el PC (antes 22,8 s): era la revisión de Windows Defender del archivo de 156 MB. |
| Instalar con las opciones por defecto | Bien, en unos 6 minutos en la VM. |
| Abrir Excubia | Se abre **sin el aviso de red de Windows**: el servidor del móvil ya no arranca si no hay móvil. |
| Motor | Se descarga solo al abrir, con barra («Preparando el motor de Claude (solo la primera vez)… 71 %»), y se comprueba con su SHA-512. |
| Elegir carpeta y enviar | Tarjeta de la carpeta (la primera vez tarda ~2 min en esta VM: primera ejecución del agente y del motor) → «FALLÓ», «El motor no tiene sesión iniciada. Pulsa "Conectar con Claude"…» y el panel con los dos pasos. |
| «Iniciar sesión con mi cuenta de Claude» | 1.ª versión: fallaba (buscaba el motor en el instalador). Arreglado: se abre la consola del motor (`setup-token`) y el navegador. No se inició sesión: haría falta la cuenta del Master. |
| Actualizar encima (instalador nuevo, `/S`) | Bien; se conserva la conversación. |

**Arreglado en esta ronda:** el estado se quedaba en «Trabajando…» con el botón Parar tras descargar el motor; el botón de inicio de sesión.
**Pendiente:** el primer arranque del agente y del motor tarda en una máquina lenta (Defender revisa 112 + 295 MB). Convendría decir «Preparando Alfred…» en vez de no mostrar nada.
