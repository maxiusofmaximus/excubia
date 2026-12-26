fn main() {
    vc_runtime();
    tauri_build::build()
}

/// La voz de este PC (dictado y lectura) necesita el runtime de Visual C++, que un Windows recién instalado no trae. Su
/// licencia permite llevarlo junto a la aplicación: se copia del Visual Studio con el que se compila a
/// `resources/vcrt/` (no va al repositorio) y el instalador lo incluye.
fn vc_runtime() {
    const DLLS: [(&str, &str); 4] = [
        ("Microsoft.VC143.CRT", "msvcp140.dll"),
        ("Microsoft.VC143.CRT", "vcruntime140.dll"),
        ("Microsoft.VC143.CRT", "vcruntime140_1.dll"),
        ("Microsoft.VC143.OpenMP", "vcomp140.dll"),
    ];
    let out = std::path::Path::new("resources").join("vcrt");
    if DLLS.iter().all(|(_, f)| out.join(f).is_file()) {
        return;
    }
    let roots = ["C:\\Program Files\\Microsoft Visual Studio", "C:\\Program Files (x86)\\Microsoft Visual Studio"];
    let redist = roots.iter().flat_map(|r| std::fs::read_dir(r).into_iter().flatten().flatten()).flat_map(|year| std::fs::read_dir(year.path()).into_iter().flatten().flatten())
        .flat_map(|edition| std::fs::read_dir(edition.path().join("VC").join("Redist").join("MSVC")).into_iter().flatten().flatten())
        .map(|v| v.path().join("x64"))
        .filter(|p| p.join("Microsoft.VC143.CRT").join("msvcp140.dll").is_file())
        .max();
    let Some(redist) = redist else {
        println!("cargo:warning=No encontré el runtime de Visual C++ (VC\\Redist): el dictado no funcionará en un Windows limpio.");
        return;
    };
    let _ = std::fs::create_dir_all(&out);
    for (dir, file) in DLLS {
        let _ = std::fs::copy(redist.join(dir).join(file), out.join(file));
    }
}
