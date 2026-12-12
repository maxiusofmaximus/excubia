# Móvil (T4, T8): plan

## Qué se reutiliza del Excubia viejo
- **Núcleo (copiado en `core/crates`):** `pake` (SPAKE2 con el código de emparejado), `pin` (certificado TLS propio y fijado por huella), `auth` (dispositivos como claves públicas, firma de cada petición, permisos) y `persist`. 164 tests.
- **Servidor (se adapta de `core/crates/api` del viejo):** escucha TLS en la LAN (`tls.rs`), comprobación de firmas (`middleware.rs`), emparejado PAKE (`routes/pake.rs`, `pake_slot.rs`) y eventos en directo (`sse.rs`).
- **App Flutter (se adapta de `apk/mobile`):** el puente Rust (firma P-256, PAKE, cliente TLS fijado, SSE), las pantallas de emparejado y el escáner QR.

## Qué cambia
- **El servidor vive dentro de la app de escritorio,** no en un servicio aparte. Si la app está cerrada, el móvil no conecta. En la v1 la app se minimiza a la bandeja.
- **Emparejar desde la interfaz:** la pantalla Móvil muestra un QR y un código. No hace falta la consola, que era el hallazgo ALTO de la VM.
- **API mínima:**
  - `GET /v1/health`
  - `POST /v1/pair/pake/start`, `/finish`
  - `GET /v1/events`: SSE con la conversación actual y lo que vaya llegando.
  - `POST /v1/messages`: pedir algo a Alfred.
  - `POST /v1/approvals/{id}`: permitir, permitir siempre o rechazar.
  - `GET /v1/grants`
- **Un solo punto de verdad:** el núcleo Rust reparte cada evento del agente a la ventana y a los móviles. La primera respuesta a una tarjeta, venga de donde venga, es la que vale.
- **Sin push en la v1** (el viejo tampoco lo tenía). Conexión en directo cuando la app del móvil está abierta.

## Cómo se prueba
- **Fontanería (emparejar, tarjetas, avisos):** con el motor simulado (`EXCUBIA_ENGINE=simulado`). Es un guion fijo de eventos que pasa por la misma política de permisos y las mismas tarjetas que el motor real. Es gratis, rápido y repetible. Se ejecuta en este PC con el emulador Android (`excubia-old-wt/mobile-toolchain/emulador.ps1`) y adb.
- **Calidad del agente (T4, T8):** con Claude de verdad, como T1 a T6.
- **Usuario nuevo:** en Windows Sandbox con el kit existente, cuando haya instalador.

## Etapas
1. **M1:** crate `server` (TLS, PAKE, firmas, SSE, rutas mínimas) con pruebas; el núcleo lo arranca dentro de Tauri; pantalla Móvil con QR y código.
2. **M2:** motor simulado en `agent/`.
3. **M3:** app Flutter mínima: emparejar, conversación Comic con Alfred, tarjeta de aprobación y enviar mensaje.
4. **M4:** prueba de punta a punta en el emulador con el motor simulado; después T4 y T8 con Claude.
