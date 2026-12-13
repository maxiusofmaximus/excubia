//! Conectar Excubia con Claude: el token de la suscripción (`claude setup-token`) o una clave de API.
//! Se guarda en el Administrador de credenciales de Windows, nunca en un archivo, y llega al agente
//! como variable de entorno al arrancarlo. Si no hay nada guardado, el motor usa la sesión de Claude
//! Code que ya tenga el PC.

use keyring::Entry;

const SERVICE: &str = "dev.excubia.app";
const USER: &str = "claude";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Credential {
    /// Token largo de la suscripción (`sk-ant-oat…`), para uso personal.
    Subscription(String),
    /// Clave de la API de Anthropic (`sk-ant-api…`).
    ApiKey(String),
}

impl Credential {
    /// Lo que pega la persona: decide qué es por su forma.
    pub fn parse(text: &str) -> Result<Self, String> {
        let t = text.trim();
        if t.starts_with("sk-ant-oat") {
            Ok(Self::Subscription(t.to_owned()))
        } else if t.starts_with("sk-ant-api") {
            Ok(Self::ApiKey(t.to_owned()))
        } else {
            Err("Eso no parece un token de Claude (empieza por sk-ant-oat…) ni una clave de API (sk-ant-api…).".to_owned())
        }
    }

    /// La variable de entorno con la que el motor la recibe.
    pub fn env(&self) -> (&'static str, &str) {
        match self {
            Self::Subscription(t) => ("CLAUDE_CODE_OAUTH_TOKEN", t),
            Self::ApiKey(k) => ("ANTHROPIC_API_KEY", k),
        }
    }
}

fn entry() -> Result<Entry, String> {
    Entry::new(SERVICE, USER).map_err(|e| e.to_string())
}

pub fn load() -> Option<Credential> {
    let text = entry().ok()?.get_password().ok()?;
    Credential::parse(&text).ok()
}

pub fn save(credential: &Credential) -> Result<(), String> {
    entry()?.set_password(credential.env().1).map_err(|e| e.to_string())
}

pub fn clear() -> Result<(), String> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_kind_comes_from_the_shape() {
        assert_eq!(Credential::parse(" sk-ant-oat01-abc ").unwrap().env().0, "CLAUDE_CODE_OAUTH_TOKEN");
        assert_eq!(Credential::parse("sk-ant-api03-abc").unwrap().env().0, "ANTHROPIC_API_KEY");
        assert!(Credential::parse("hola").is_err());
    }
}
