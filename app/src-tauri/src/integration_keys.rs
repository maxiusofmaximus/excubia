//! Claves de las integraciones, en el almacén de credenciales de Windows (nunca en archivos de Excubia).
//! Windows guarda como mucho 2560 bytes por credencial (1280 letras) y el permiso de AWS es más largo: lo que no cabe va en
//! varias credenciales, y la principal dice cuántas son.

use keyring::Entry;

const SERVICE: &str = "dev.excubia.app";
/// Unidades UTF-16 por credencial, por debajo del tope de Windows.
const ROOM: usize = 1200;
const SPLIT: &str = "@partes:";

trait Vault {
    fn get(&self, name: &str) -> Option<String>;
    fn set(&self, name: &str, value: &str) -> Result<(), String>;
    fn del(&self, name: &str) -> Result<(), String>;
}

struct Windows;

impl Windows {
    fn entry(name: &str) -> Result<Entry, String> {
        Entry::new(SERVICE, name).map_err(|e| e.to_string())
    }
}

impl Vault for Windows {
    fn get(&self, name: &str) -> Option<String> {
        Self::entry(name).ok()?.get_password().ok()
    }
    fn set(&self, name: &str, value: &str) -> Result<(), String> {
        Self::entry(name)?.set_password(value).map_err(|e| e.to_string())
    }
    fn del(&self, name: &str) -> Result<(), String> {
        match Self::entry(name)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

fn main_name(id: &str) -> String {
    format!("integracion:{id}")
}

/// Los nombres de las partes que anuncia la credencial principal («@partes:a:3»), si está partida.
fn parts(id: &str, head: &str) -> Option<Vec<String>> {
    let (turn, n) = head.strip_prefix(SPLIT)?.split_once(':')?;
    let n: usize = n.parse().ok().filter(|n| *n <= 64)?;
    Some((0..n).map(|k| format!("integracion:{id}:{turn}:{k}")).collect())
}

fn split(value: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut used = 0;
    for c in value.chars() {
        if used + c.len_utf16() > ROOM {
            out.push(String::new());
            used = 0;
        }
        used += c.len_utf16();
        out.last_mut().unwrap().push(c);
    }
    out
}

fn read(v: &impl Vault, id: &str) -> Option<String> {
    let head = v.get(&main_name(id))?;
    let whole = match parts(id, &head) {
        Some(names) => names.iter().map(|n| v.get(n)).collect::<Option<String>>()?,
        None => head,
    };
    Some(whole).filter(|k| !k.trim().is_empty())
}

/// Las partes nuevas van con otro nombre y la principal cambia al final: si algo falla a medias, queda lo de antes.
fn write(v: &impl Vault, id: &str, value: &str) -> Result<(), String> {
    let old = v.get(&main_name(id)).unwrap_or_default();
    let pieces = split(value);
    if pieces.len() == 1 {
        v.set(&main_name(id), value)?;
    } else {
        let turn = if old.starts_with("@partes:a:") { "b" } else { "a" };
        let head = format!("{SPLIT}{turn}:{}", pieces.len());
        let names = parts(id, &head).ok_or("Ese permiso es demasiado largo para guardarlo.")?;
        let done = names.iter().zip(&pieces).try_for_each(|(n, p)| v.set(n, p)).and_then(|()| v.set(&main_name(id), &head));
        if let Err(e) = done {
            names.iter().for_each(|n| drop(v.del(n)));
            return Err(e);
        }
    }
    parts(id, &old).unwrap_or_default().iter().for_each(|n| drop(v.del(n)));
    Ok(())
}

fn erase(v: &impl Vault, id: &str) -> Result<(), String> {
    let old = v.get(&main_name(id)).unwrap_or_default();
    for n in parts(id, &old).unwrap_or_default() {
        v.del(&n)?;
    }
    v.del(&main_name(id))
}

pub fn load(id: &str) -> Option<String> {
    read(&Windows, id)
}

/// Guarda tal cual, en las credenciales que hagan falta.
pub fn store(id: &str, value: &str) -> Result<(), String> {
    write(&Windows, id, value)
}

pub fn remove(id: &str) -> Result<(), String> {
    erase(&Windows, id)
}

/// Guarda la clave que pegó la persona (sin espacios alrededor); vacía o `None`, la borra.
pub fn save(id: &str, key: Option<&str>) -> Result<(), String> {
    match key.map(str::trim).filter(|k| !k.is_empty()) {
        Some(k) if k.len() > 4096 || k.chars().any(char::is_control) => Err("Esa clave no parece válida: pégala de nuevo, sin saltos de línea.".into()),
        Some(k) => store(id, k),
        None => remove(id),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{cell::RefCell, collections::BTreeMap};

    /// Como Windows: no admite más de 1280 unidades. `left`: cuántas escrituras quedan antes de fallar.
    struct Fake { map: RefCell<BTreeMap<String, String>>, left: RefCell<usize> }

    impl Vault for Fake {
        fn get(&self, name: &str) -> Option<String> {
            self.map.borrow().get(name).cloned()
        }
        fn set(&self, name: &str, value: &str) -> Result<(), String> {
            if value.encode_utf16().count() > 1280 || *self.left.borrow() == 0 {
                return Err("no cabe".into());
            }
            *self.left.borrow_mut() -= 1;
            self.map.borrow_mut().insert(name.into(), value.into());
            Ok(())
        }
        fn del(&self, name: &str) -> Result<(), String> {
            self.map.borrow_mut().remove(name);
            Ok(())
        }
    }

    #[test]
    fn un_permiso_largo_se_guarda_en_partes_y_no_deja_restos() {
        let v = Fake { map: Default::default(), left: RefCell::new(1000) };
        let (a, b) = ("ñ😀x".repeat(1500), "y".repeat(3000));
        for value in [a.as_str(), b.as_str(), "corta", a.as_str()] {
            write(&v, "aws", value).unwrap();
            assert_eq!(read(&v, "aws").as_deref(), Some(value));
            let n = split(value).len();
            assert_eq!(v.map.borrow().len(), if n == 1 { 1 } else { n + 1 }, "sin partes viejas");
        }
        erase(&v, "aws").unwrap();
        assert!(v.map.borrow().is_empty() && read(&v, "aws").is_none());
    }

    #[test]
    fn si_falla_a_medias_queda_lo_de_antes() {
        let v = Fake { map: Default::default(), left: RefCell::new(1000) };
        let old = "a".repeat(3000);
        write(&v, "aws", &old).unwrap();
        *v.left.borrow_mut() = 2;
        assert!(write(&v, "aws", &"b".repeat(3000)).is_err());
        assert_eq!(read(&v, "aws"), Some(old));
        assert_eq!(v.map.borrow().len(), 4);
    }
}
