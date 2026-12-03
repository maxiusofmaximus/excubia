# Excubia

Tu equipo de agentes de IA, a la vista y bajo tu control. Excubia aloja en tu
PC agentes de línea de comandos (Claude Code, Codex, opencode y otros), te los
muestra en una app de escritorio y otra de móvil, y te pide el visto bueno
antes de que hagan nada delicado.

Alfred, el director técnico, coordina a un equipo contratado por oficio:
programación, vídeo, diseño, audio, documentos y más. Hablas con él en un
chat, y te avisa cuando necesita tu aprobación o termina lo que le pediste.

## Instalar

### Escritorio (Windows 10/11, 64 bits)

En PowerShell:

```powershell
irm https://raw.githubusercontent.com/maxiusofmaximus/excubia/main/desktop/scripts/install.ps1 | iex
```

Descarga la última versión, comprueba su huella SHA-256 y la instala para tu
usuario. Repite el mismo comando para actualizar. Si prefieres el instalador,
está en [Releases](https://github.com/maxiusofmaximus/excubia/releases)
(`Excubia-X.Y.Z-setup.exe`, etiquetas `desktop-v…`).

El escritorio trae dentro el host, el programa que aloja a los agentes: no hay
nada más que instalar. Los agentes sí van aparte: Excubia usa los que ya tengas
en el PC (`claude`, `codex`, `commandcode`, `gemini` u `opencode`).

### Desinstalar (Windows)

Abre **Configuración → Aplicaciones → Aplicaciones instaladas**, busca
**Excubia** y pulsa **Desinstalar**. También puedes ejecutar `uninstall.exe` desde
la carpeta donde instalaste Excubia. Se quitan la app y el host incluido; los
agentes que hayas instalado aparte se gestionan por separado.

La configuración y los datos suelen guardarse en
`%APPDATA%\dev.excubia.desktop`; los registros y datos de WebView2, en
`%LOCALAPPDATA%\dev.excubia.desktop`. Una instalación anterior o personalizada
puede usar otras carpetas. Revisa qué datos deseas conservar antes de borrarlos.

### Móvil (Android)

Descarga el APK de la [última versión](https://github.com/maxiusofmaximus/excubia/releases/latest)
e instálalo. Después empareja el móvil con tu PC: en el escritorio, abre
**Dispositivos**, escanea el QR con el móvil y comprueba que el código corto
coincide en las dos pantallas.

Paso a paso: [guía de usuario](https://maxiusofmaximus.github.io/excubia/guide/).

## Cómo funciona

```
agentes CLI ──pty──▶ host (Rust, en tu PC)
                       │
                       └─ API HTTPS firmada   loopback; LAN con TLS fijado
                              │
                ┌─────────────┴──────────────┐
          Escritorio (Tauri)          App móvil (Flutter)
```

- **Ningún puerto abierto a internet.** El host escucha en tu PC y, si lo
  pides, en tu red local, siempre con TLS y la huella del host fijada en cada
  dispositivo.
- **Sin contraseñas ni tokens compartidos.** Cada dispositivo tiene su propia
  clave y firma cada petición; puedes revocar uno sin tocar los demás.
- **Tú apruebas lo delicado.** Las acciones sensibles de un agente esperan tu
  visto bueno en el escritorio o en el móvil.

## Privacidad y conexiones de red

Excubia no incluye actualización automática ni telemetría: no hemos encontrado
ninguna de las dos cosas en el código. Estas son las conexiones que hace la app
y cuándo se producen:

- **Dentro de tu PC.** El escritorio arranca al abrirse el host que lleva dentro
  y habla con él por el bucle local (127.0.0.1). Nada sale de tu equipo.
- **Red local (LAN), apagada por defecto.** Solo se usa si activas el
  emparejamiento por LAN (`lan_pairing`, `false` por defecto). Entonces el host
  escucha en tu red con TLS y anuncia su servicio por mDNS mientras hay un código
  de emparejamiento activo.
- **Móvil.** La app de Android solo se conecta con el PC que emparejaste y
  consulta su estado mientras está abierta. Pide internet, cámara (para escanear
  el QR), micrófono (voz), contactos (si los importas) y notificaciones.
- **Correo de Microsoft 365 (Microsoft Graph).** Solo si añades una cuenta de
  correo. Excubia lee, redacta, mueve o envía correo cuando se lo pides tú o un
  agente que tú diriges, y cada envío espera tu aprobación. Para no usarlo, no
  añadas ninguna cuenta.
- **Agentes de IA** (`claude`, `codex`, `commandcode`, `gemini`, `opencode`).
  Cada uno se conecta a su proveedor cuando trabaja en lo que le pediste. Esas
  conexiones las hace el propio agente, no Excubia. En `opencode`, Excubia escribe
  una configuración con la actualización automática, compartir y la búsqueda web
  desactivadas; para los demás, las actualizaciones y la telemetría se desactivan
  en cada herramienta.
- **Puntuador de aprobaciones, apagado por defecto** (`backend = "none"`). Si lo
  configuras, manda la pregunta de cada aprobación a un modelo local
  (`local_http`, solo en 127.0.0.1 o localhost) o a un endpoint `https` en la nube
  (`cloud`) con la clave que indiques.
- **Instalación y actualización manuales.** `install.ps1` consulta la API de
  GitHub y descarga el instalador solo cuando lo ejecutas. La app no se actualiza
  sola: repite el comando para actualizar.

## Code signing policy

Free code signing provided by SignPath.io, certificate by SignPath Foundation

- Committers and reviewers: maxiusofmaximus
- Approvers: maxiusofmaximus

**Estado actual:** el repositorio todavía no tiene un flujo que publique el
instalador de escritorio desde GitHub Actions. Hoy los binarios se compilan en un
equipo local. Hasta que exista ese flujo, esta sección describe el objetivo y no
una práctica vigente: ningún binario publicado está declarado como construido en
GitHub Actions.

## Documentación

- [Guía de usuario](https://maxiusofmaximus.github.io/excubia/guide/): instalar, emparejar, chat con Alfred, aprobaciones, problemas frecuentes.
- [Documentación técnica](https://maxiusofmaximus.github.io/excubia/docs/) y [referencia de API](https://maxiusofmaximus.github.io/excubia/api/).
- Contratos de la API del host: [`docs/contracts/`](docs/contracts/).

## Código

| Carpeta | Qué es |
|---------|--------|
| [`core/`](core/) | Núcleo en Rust: el host (`excubia-host`) y sus crates `excubia-*` |
| [`desktop/`](desktop/) | App de escritorio (Tauri 2) |
| [`apk/`](apk/) | App de Android (Flutter, con núcleo Rust) |
| [`docs/`](docs/) | Guía, documentación técnica y contratos |

Cada carpeta tiene su README con cómo compilar y probar. Para el núcleo:

```bash
cd core
cargo build --workspace
cargo run -p excubia-host --bin excubia-host -- --help
cargo test --workspace
```

## Problemas y sugerencias

Abre una [issue](https://github.com/maxiusofmaximus/excubia/issues).

## Licencia

[MIT](LICENSE).
