//! La pantalla del PC para el móvil: captura (GDI), JPEG (WIC, el de Windows) y el aviso que se ve mientras alguien
//! mira. Solo imagen en memoria: no se guarda nada en disco.

use std::sync::Mutex;

use excubia_server::screen::{Monitor, ScreenSource, Shot, ShotError};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const NOTICE: &str = "aviso-pantalla";
const NOTICE_SIZE: (f64, f64) = (430.0, 52.0);

pub struct PcScreen {
    app: AppHandle,
    notice: Mutex<Option<WebviewWindow>>,
}

impl PcScreen {
    pub fn new(app: AppHandle) -> Self {
        Self { app, notice: Mutex::new(None) }
    }
}

impl ScreenSource for PcScreen {
    fn monitors(&self) -> Vec<Monitor> {
        capture::monitors().into_iter().map(|m| m.info).collect()
    }

    fn shot(&self, monitor: u32, max_width: u32, last: Option<u64>) -> Result<Option<Shot>, ShotError> {
        capture::shot(monitor, max_width, last)
    }

    fn show_notice(&self, who: &str) -> bool {
        let mut slot = self.notice.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if slot.is_none() {
            // Arriba y centrado en la pantalla principal, encima de todo y sin quitar el foco.
            let x = self.app.primary_monitor().ok().flatten().map_or(200.0, |m| {
                let wide = f64::from(m.size().width) / m.scale_factor();
                f64::from(m.position().x) / m.scale_factor() + (wide - NOTICE_SIZE.0) / 2.0
            });
            let built = WebviewWindowBuilder::new(&self.app, NOTICE, WebviewUrl::default())
                .title("Excubia: están viendo tu pantalla")
                .inner_size(NOTICE_SIZE.0, NOTICE_SIZE.1)
                .position(x, 8.0)
                .decorations(false)
                .resizable(false)
                .maximizable(false)
                .minimizable(false)
                .skip_taskbar(true)
                .always_on_top(true)
                .visible_on_all_workspaces(true)
                .focused(false)
                .build();
            match built {
                Ok(w) => *slot = Some(w),
                Err(_) => return false,
            }
        }
        let seen = slot.as_ref().is_some_and(|w| w.show().is_ok() && w.is_visible().unwrap_or(false));
        let _ = self.app.emit("screen", serde_json::json!({ "watcher": who }));
        seen
    }

    fn hide_notice(&self) {
        if let Some(w) = self.notice.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take() {
            let _ = w.destroy();
        }
        let _ = self.app.emit("screen", serde_json::json!({ "watcher": null }));
    }
}

fn screen(app: &AppHandle) -> Result<std::sync::Arc<excubia_server::screen::Screen>, String> {
    Ok(crate::agent::hub(&app.state::<crate::agent::AgentState>())?.screen())
}

#[tauri::command(async)]
pub fn screen_status(app: AppHandle) -> Result<serde_json::Value, String> {
    let s = screen(&app)?;
    Ok(serde_json::json!({ "on": s.is_on(), "watcher": s.watcher() }))
}

/// Encender o apagar. Apagar corta en el momento a quien esté mirando.
#[tauri::command(async)]
pub fn screen_set(app: AppHandle, on: bool) -> Result<(), String> {
    let result = screen(&app)?.set_on(on);
    let _ = app.emit("screen", serde_json::json!({ "on": on }));
    result
}

/// Cerrar el aviso (Alt+F4) es cortar: nunca se mira sin aviso.
pub fn cut(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = screen_set(app, false);
    });
}

/// El tamaño al que se envía: el del monitor, o más pequeño si el móvil pide menos.
fn fit(width: u32, height: u32, max_width: u32) -> (u32, u32) {
    if width <= max_width || width == 0 {
        return (width, height);
    }
    (max_width, (u64::from(height) * u64::from(max_width) / u64::from(width)).max(1) as u32)
}

/// Huella de los píxeles (FNV de 8 en 8 bytes): basta para saber si la pantalla cambió.
fn fingerprint(pixels: &[u8]) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325_u64;
    let chunks = pixels.chunks_exact(8);
    let rest = chunks.remainder();
    for c in chunks {
        h = (h ^ u64::from_le_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]])).wrapping_mul(0x0100_0000_01b3);
        h ^= h >> 29;
    }
    for b in rest {
        h = (h ^ u64::from(*b)).wrapping_mul(0x0100_0000_01b3);
    }
    h
}

#[cfg(windows)]
mod capture {
    use super::{fingerprint, fit, Monitor, Shot, ShotError};
    use windows::core::{w, BOOL, PWSTR};
    use windows::Win32::Foundation::{HANDLE, HGLOBAL, LPARAM, RECT};
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, EnumDisplayMonitors, GetDC, GetMonitorInfoW, ReleaseDC, SelectObject,
        SetBrushOrgEx, SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, HALFTONE, HBITMAP, HDC, HGDIOBJ, HMONITOR,
        MONITORINFO, SRCCOPY,
    };
    use windows::Win32::Graphics::Imaging::{
        CLSID_WICImagingFactory, GUID_ContainerFormatJpeg, GUID_WICPixelFormat24bppBGR, IWICImagingFactory, WICBitmapEncoderNoCache,
    };
    use windows::Win32::System::Com::StructuredStorage::{CreateStreamOnHGlobal, PROPBAG2};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET};
    use windows::Win32::System::StationsAndDesktops::{CloseDesktop, OpenInputDesktop, DESKTOP_CONTROL_FLAGS, DESKTOP_READOBJECTS};
    use windows::Win32::System::Variant::VARIANT;
    use windows::Win32::UI::WindowsAndMessaging::{
        DrawIconEx, GetCursorInfo, GetIconInfo, CURSORINFO, CURSOR_SHOWING, DI_NORMAL, HICON, ICONINFO, MONITORINFOF_PRIMARY,
    };

    const QUALITY: f32 = 0.6;

    pub struct Found {
        pub info: Monitor,
        rect: RECT,
    }

    unsafe extern "system" fn collect(m: HMONITOR, _: HDC, _: *mut RECT, out: LPARAM) -> BOOL {
        // SAFETY: `out` es el `Vec` que pasa `monitors`, vivo durante la enumeración.
        unsafe { (*(out.0 as *mut Vec<HMONITOR>)).push(m) };
        BOOL(1)
    }

    pub fn monitors() -> Vec<Found> {
        let mut handles: Vec<HMONITOR> = Vec::new();
        // SAFETY: la enumeración es síncrona: el puntero no sobrevive a la llamada.
        unsafe {
            let _ = EnumDisplayMonitors(None, None, Some(collect), LPARAM(&raw mut handles as isize));
        }
        handles
            .into_iter()
            .enumerate()
            .filter_map(|(i, m)| {
                let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
                // SAFETY: `info` lleva su tamaño puesto.
                if !unsafe { GetMonitorInfoW(m, &raw mut info) }.as_bool() {
                    return None;
                }
                let (r, id) = (info.rcMonitor, i as u32 + 1);
                let primary = info.dwFlags & MONITORINFOF_PRIMARY != 0;
                Some(Found {
                    info: Monitor {
                        id,
                        name: format!("Pantalla {id}"),
                        width: (r.right - r.left).unsigned_abs(),
                        height: (r.bottom - r.top).unsigned_abs(),
                        primary,
                    },
                    rect: r,
                })
            })
            .collect()
    }

    /// Con el PC bloqueado o un aviso de administrador, el escritorio que se ve no es el de la persona.
    fn locked() -> bool {
        // SAFETY: se cierra lo que se abre.
        unsafe {
            match OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_READOBJECTS) {
                Ok(d) => {
                    let _ = CloseDesktop(d);
                    false
                }
                Err(_) => true,
            }
        }
    }

    /// Lienzo en memoria: suelta sus piezas pase lo que pase.
    struct Canvas {
        screen: HDC,
        dc: HDC,
        bitmap: HBITMAP,
        old: HGDIOBJ,
        bits: *mut u8,
        len: usize,
    }

    impl Canvas {
        fn new(w: u32, h: u32) -> Result<Self, ShotError> {
            let info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w as i32,
                    biHeight: -(h as i32), // de arriba abajo
                    biPlanes: 1,
                    biBitCount: 24,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits = std::ptr::null_mut();
            // SAFETY: llamadas GDI con descriptores propios; si falla el mapa de bits, se sueltan los anteriores.
            unsafe {
                let screen = GetDC(None);
                let dc = CreateCompatibleDC(Some(screen));
                match CreateDIBSection(Some(screen), &raw const info, DIB_RGB_COLORS, &raw mut bits, None::<HANDLE>, 0) {
                    Ok(bitmap) if !bits.is_null() => {
                        let old = SelectObject(dc, bitmap.into());
                        Ok(Self { screen, dc, bitmap, old, bits: bits.cast(), len: (stride(w) * h) as usize })
                    }
                    _ => {
                        let _ = DeleteDC(dc);
                        ReleaseDC(None, screen);
                        Err(ShotError::Failed("sin memoria para la imagen".into()))
                    }
                }
            }
        }

        fn pixels(&self) -> &[u8] {
            // SAFETY: `CreateDIBSection` reservó `len` bytes (filas de 24 bits alineadas a 4) y viven con `self`.
            unsafe { std::slice::from_raw_parts(self.bits, self.len) }
        }
    }

    impl Drop for Canvas {
        fn drop(&mut self) {
            // SAFETY: cada pieza se creó en `new` y se suelta una sola vez.
            unsafe {
                SelectObject(self.dc, self.old);
                let _ = DeleteObject(self.bitmap.into());
                let _ = DeleteDC(self.dc);
                ReleaseDC(None, self.screen);
            }
        }
    }

    const fn stride(w: u32) -> u32 {
        (w * 3).div_ceil(4) * 4
    }

    pub fn shot(id: u32, max_width: u32, last: Option<u64>) -> Result<Option<Shot>, ShotError> {
        if locked() {
            return Err(ShotError::Locked);
        }
        let all = monitors();
        // Si desenchufaron esa pantalla, se enseña la principal.
        let m = all.iter().find(|m| m.info.id == id).or_else(|| all.iter().find(|m| m.info.primary)).ok_or_else(|| ShotError::Failed("no hay ninguna pantalla".into()))?;
        let (sw, sh) = (m.info.width as i32, m.info.height as i32);
        let (w, h) = fit(m.info.width, m.info.height, max_width);
        let canvas = Canvas::new(w, h)?;
        // SAFETY: descriptores válidos mientras vive `canvas`.
        unsafe {
            SetStretchBltMode(canvas.dc, HALFTONE);
            let _ = SetBrushOrgEx(canvas.dc, 0, 0, None);
            if !StretchBlt(canvas.dc, 0, 0, w as i32, h as i32, Some(canvas.screen), m.rect.left, m.rect.top, sw, sh, SRCCOPY).as_bool() {
                return Err(if locked() { ShotError::Locked } else { ShotError::Failed("Windows no dejó copiar la pantalla".into()) });
            }
            draw_cursor(canvas.dc, m.rect, f64::from(w) / f64::from(sw.max(1)));
        }
        let key = fingerprint(canvas.pixels());
        if last == Some(key) {
            return Ok(None);
        }
        let jpeg = encode(canvas.pixels(), w, h).map_err(|e| ShotError::Failed(format!("no se pudo comprimir: {}", e.message())))?;
        Ok(Some(Shot { key, jpeg }))
    }

    /// Windows no incluye el puntero en la copia: se dibuja donde está.
    unsafe fn draw_cursor(dc: HDC, screen: RECT, scale: f64) {
        let mut c = CURSORINFO { cbSize: size_of::<CURSORINFO>() as u32, ..Default::default() };
        // SAFETY: estructuras propias; los mapas de bits que da `GetIconInfo` se borran aquí.
        unsafe {
            if GetCursorInfo(&raw mut c).is_err() || c.flags != CURSOR_SHOWING {
                return;
            }
            let icon = HICON(c.hCursor.0);
            let mut i = ICONINFO::default();
            if GetIconInfo(icon, &raw mut i).is_err() {
                return;
            }
            let _ = DeleteObject(i.hbmMask.into());
            if !i.hbmColor.is_invalid() {
                let _ = DeleteObject(i.hbmColor.into());
            }
            let at = |v: i32, from: i32, hot: u32| (f64::from(v - from) * scale) as i32 - hot as i32;
            let _ = DrawIconEx(dc, at(c.ptScreenPos.x, screen.left, i.xHotspot), at(c.ptScreenPos.y, screen.top, i.yHotspot), icon, 0, 0, 0, None, DI_NORMAL);
        }
    }

    fn encode(pixels: &[u8], w: u32, h: u32) -> windows::core::Result<Vec<u8>> {
        // SAFETY: COM en este hilo (repetir la llamada no molesta); los búferes viven durante cada llamada.
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let factory: IWICImagingFactory = CoCreateInstance(&CLSID_WICImagingFactory, None, CLSCTX_INPROC_SERVER)?;
            let stream = CreateStreamOnHGlobal(HGLOBAL::default(), true)?;
            let encoder = factory.CreateEncoder(&GUID_ContainerFormatJpeg, std::ptr::null())?;
            encoder.Initialize(&stream, WICBitmapEncoderNoCache)?;
            let (mut frame, mut props) = (None, None);
            encoder.CreateNewFrame(&raw mut frame, &raw mut props)?;
            let frame = frame.ok_or_else(windows::core::Error::empty)?;
            if let Some(p) = &props {
                let option = PROPBAG2 { pstrName: PWSTR(w!("ImageQuality").as_ptr().cast_mut()), ..Default::default() };
                let value = VARIANT::from(QUALITY);
                p.Write(1, &raw const option, &raw const value)?;
            }
            frame.Initialize(props.as_ref())?;
            frame.SetSize(w, h)?;
            let mut format = GUID_WICPixelFormat24bppBGR;
            frame.SetPixelFormat(&raw mut format)?;
            frame.WritePixels(h, stride(w), pixels)?;
            frame.Commit()?;
            encoder.Commit()?;
            let mut stat = STATSTG::default();
            stream.Stat(&raw mut stat, STATFLAG_NONAME)?;
            let mut out = vec![0u8; stat.cbSize as usize];
            stream.Seek(0, STREAM_SEEK_SET, None)?;
            let mut read = 0u32;
            stream.Read(out.as_mut_ptr().cast(), out.len() as u32, Some(&raw mut read)).ok()?;
            out.truncate(read as usize);
            Ok(out)
        }
    }
}

#[cfg(not(windows))]
mod capture {
    use super::{Monitor, Shot, ShotError};
    pub struct Found {
        pub info: Monitor,
    }
    pub fn monitors() -> Vec<Found> {
        Vec::new()
    }
    pub fn shot(_: u32, _: u32, _: Option<u64>) -> Result<Option<Shot>, ShotError> {
        Err(ShotError::Failed("solo en Windows".into()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn se_reduce_sin_deformar_y_nunca_se_agranda() {
        assert_eq!(fit(2560, 1440, 1280), (1280, 720));
        assert_eq!(fit(1366, 768, 1920), (1366, 768));
        assert_eq!(fit(1080, 1920, 540), (540, 960));
    }

    #[test]
    fn la_huella_nota_un_solo_pixel() {
        let a = vec![7u8; 1003];
        for i in [0, 500, 1002] {
            let mut b = a.clone();
            b[i] = 8;
            assert_ne!(fingerprint(&a), fingerprint(&b));
        }
        assert_eq!(fingerprint(&a), fingerprint(&a.clone()));
    }

    /// Con una pantalla de verdad: `cargo test --lib --offline pantalla_real -- --ignored --nocapture`. No guarda la imagen.
    #[test]
    #[ignore = "necesita un escritorio"]
    fn pantalla_real() {
        let all = capture::monitors();
        assert!(all.iter().any(|m| m.info.primary));
        for width in [1280, 3840] {
            let t = std::time::Instant::now();
            let mut bytes = 0;
            for _ in 0..10 {
                let s = capture::shot(1, width, None).expect("captura").expect("imagen");
                assert!(s.jpeg.starts_with(&[0xFF, 0xD8]) && s.jpeg.ends_with(&[0xFF, 0xD9]));
                bytes = s.jpeg.len();
            }
            println!("ancho {width}: {} ms por imagen, {} KB", t.elapsed().as_millis() / 10, bytes / 1024);
        }
    }
}
