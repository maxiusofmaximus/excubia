//! Copias de trabajo separadas (`git worktree`): cuando dos conversaciones trabajan a la vez en el mismo
//! repositorio, la segunda lo hace en su propia copia y rama, y la persona trae los cambios cuando quiera.
//! Nunca se hace push ni se toca otra rama que la actual de la carpeta de la persona.

use std::path::{Path, PathBuf};
use std::process::Command;

/// Dónde está git: el del PATH o, si la persona lo instaló con Excubia ya abierto (su PATH no lo ve
/// hasta reiniciar), donde lo deja Git for Windows.
fn git_program() -> PathBuf {
    #[cfg(windows)]
    {
        let in_path = std::env::var_os("PATH")
            .is_some_and(|p| std::env::split_paths(&p).any(|d| d.join("git.exe").is_file()));
        if !in_path {
            let roots = ["ProgramFiles", "ProgramW6432", "LOCALAPPDATA"];
            let found = roots.iter().filter_map(|v| std::env::var_os(v)).find_map(|r| {
                let base = PathBuf::from(r);
                [base.join("Git").join("cmd").join("git.exe"), base.join("Programs").join("Git").join("cmd").join("git.exe")]
                    .into_iter()
                    .find(|p| p.is_file())
            });
            if let Some(p) = found {
                return p;
            }
        }
    }
    PathBuf::from("git")
}

/// Ejecuta git en `dir` y devuelve su salida, o el error que dio.
fn git(dir: &Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new(git_program());
    cmd.arg("-C").arg(dir).args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // sin abrir una consola
    }
    let out = cmd.output().map_err(|e| format!("no se pudo ejecutar git: {e}"))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).trim().to_owned())
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_owned();
        Err(if err.is_empty() { String::from_utf8_lossy(&out.stdout).trim().to_owned() } else { err })
    }
}

fn norm(p: &str) -> String {
    p.replace('\\', "/").trim_end_matches('/').to_lowercase()
}

/// La raíz del repositorio git que contiene `folder` (None si no es un repositorio o no tiene commits).
pub fn repo_root(folder: &Path) -> Option<PathBuf> {
    git(folder, &["rev-parse", "--verify", "-q", "HEAD"]).ok()?;
    git(folder, &["rev-parse", "--show-toplevel"]).ok().map(PathBuf::from)
}

/// Una copia separada recién hecha: dónde está, dónde trabaja Alfred dentro de ella y su rama.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Copy {
    pub path: PathBuf,
    pub cwd: PathBuf,
    pub branch: String,
    pub root: PathBuf,
}

/// Crear una copia de `folder` en `dest`, en una rama nueva `branch` que sale del último commit.
pub fn create(folder: &Path, dest: &Path, branch: &str) -> Result<Copy, String> {
    let root = repo_root(folder).ok_or("la carpeta no es un repositorio git con commits")?;
    // Si la carpeta es una subcarpeta del repositorio, Alfred trabaja en la misma subcarpeta de la copia.
    let (r, f) = (norm(&root.to_string_lossy()), norm(&folder.to_string_lossy()));
    let rel = f.strip_prefix(&r).map(|x| folder.to_string_lossy()[folder.to_string_lossy().len() - x.len()..].trim_start_matches(['/', '\\']).to_owned()).unwrap_or_default();
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    git(&root, &["worktree", "add", "-b", branch, &dest.to_string_lossy(), "HEAD"])?;
    let cwd = if rel.is_empty() { dest.to_path_buf() } else { dest.join(rel) };
    Ok(Copy { path: dest.to_path_buf(), cwd, branch: branch.to_owned(), root })
}

/// Guardar en un commit lo que haya cambiado en la copia. Devuelve si había algo que guardar.
pub fn save(copy: &Path, message: &str) -> Result<bool, String> {
    git(copy, &["add", "-A"])?;
    if git(copy, &["diff", "--cached", "--quiet"]).is_ok() {
        return Ok(false);
    }
    // Con la identidad del repositorio; si no tiene, una de Excubia (el commit es local).
    git(copy, &["commit", "-q", "-m", message])
        .or_else(|_| git(copy, &["-c", "user.name=Excubia", "-c", "user.email=excubia@localhost", "commit", "-q", "-m", message]))?;
    Ok(true)
}

#[derive(Debug, PartialEq, Eq)]
pub enum MergeError {
    /// Los cambios chocan con los de la carpeta: no se tocó nada (se deshizo el intento).
    Conflict,
    /// Otro motivo (por ejemplo, cambios sin guardar en la carpeta que la mezcla pisaría).
    Other(String),
}

/// Traer la rama de la copia a la rama actual de la carpeta de la persona.
pub fn merge(root: &Path, branch: &str, message: &str) -> Result<(), MergeError> {
    match git(root, &["merge", "--no-ff", "-m", message, branch]) {
        Ok(_) => Ok(()),
        Err(e) => {
            let conflicted = git(root, &["diff", "--name-only", "--diff-filter=U"]).is_ok_and(|o| !o.is_empty());
            if conflicted {
                let _ = git(root, &["merge", "--abort"]);
                Err(MergeError::Conflict)
            } else {
                Err(MergeError::Other(e))
            }
        }
    }
}

/// Quitar la copia. Con `drop_branch`, también su rama (solo si ya está traída: `-d` no borra trabajo).
pub fn remove(root: &Path, copy: &Path, branch: &str, drop_branch: bool) -> Result<(), String> {
    git(root, &["worktree", "remove", "--force", &copy.to_string_lossy()])?;
    if drop_branch {
        git(root, &["branch", "-d", branch])?;
    }
    Ok(())
}

/// La rama actual de la carpeta (para decirle a Alfred qué traer si hay choques).
pub fn current_branch(root: &Path) -> Option<String> {
    git(root, &["rev-parse", "--abbrev-ref", "HEAD"]).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("excubia-wt-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("web")).unwrap();
        std::fs::write(dir.join("web/a.txt"), "uno\n").unwrap();
        git(&dir, &["init", "-q", "-b", "main"]).unwrap();
        git(&dir, &["add", "-A"]).unwrap();
        git(&dir, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "inicio"]).unwrap();
        git(&dir, &["config", "user.name", "t"]).unwrap();
        git(&dir, &["config", "user.email", "t@t"]).unwrap();
        dir
    }

    #[test]
    fn una_copia_se_trabaja_aparte_y_se_trae_a_la_carpeta() {
        let dir = repo("trae");
        let dest = dir.with_extension("copia");
        let _ = std::fs::remove_dir_all(&dest);
        // Desde una subcarpeta: Alfred trabaja en la misma subcarpeta de la copia.
        let c = create(&dir.join("web"), &dest, "excubia/carrito").unwrap();
        assert!(c.cwd.ends_with("web"));
        std::fs::write(c.cwd.join("b.txt"), "carrito\n").unwrap();
        assert!(!dir.join("web/b.txt").exists(), "la carpeta de la persona no cambia hasta traerlo");
        assert!(save(&c.path, "Excubia: carrito").unwrap());
        assert!(!save(&c.path, "nada").unwrap(), "sin cambios no hay commit");
        merge(&c.root, "excubia/carrito", "Traer carrito").unwrap();
        assert_eq!(std::fs::read_to_string(dir.join("web/b.txt")).unwrap().trim(), "carrito");
        remove(&c.root, &c.path, "excubia/carrito", true).unwrap();
        assert!(!dest.exists());
        assert!(git(&dir, &["rev-parse", "--verify", "-q", "excubia/carrito"]).is_err(), "rama borrada tras traerla");
    }

    #[test]
    fn si_chocan_no_se_toca_nada() {
        let dir = repo("choque");
        let dest = dir.with_extension("copia");
        let _ = std::fs::remove_dir_all(&dest);
        let c = create(&dir, &dest, "excubia/x").unwrap();
        std::fs::write(c.cwd.join("web/a.txt"), "copia\n").unwrap();
        save(&c.path, "copia").unwrap();
        std::fs::write(dir.join("web/a.txt"), "carpeta\n").unwrap();
        save(&dir, "carpeta").unwrap();
        assert_eq!(merge(&c.root, "excubia/x", "m"), Err(MergeError::Conflict));
        assert_eq!(std::fs::read_to_string(dir.join("web/a.txt")).unwrap().trim(), "carpeta");
        assert!(git(&dir, &["status", "--porcelain"]).unwrap().is_empty(), "sin mezcla a medias");
        // Al archivar sin traer: se quita la copia pero la rama queda (el trabajo no se pierde).
        remove(&c.root, &c.path, "excubia/x", false).unwrap();
        assert!(git(&dir, &["rev-parse", "--verify", "-q", "excubia/x"]).is_ok());
    }

    #[test]
    fn sin_git_no_hay_copia() {
        let dir = std::env::temp_dir().join(format!("excubia-wt-nogit-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(repo_root(&dir), None);
    }
}
