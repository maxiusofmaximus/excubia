//! Las voces de Windows (las del Narrador): gratis, sin internet y sin descargar nada. Son la reserva: de fábrica se usa la natural, que se descarga.

pub struct Voice {
    pub name: String,
    pub language: String,
}

/// La primera en español, prefiriendo la región de la persona (es-CO); si no hay de su región, la primera que tenga Windows.
pub fn pick<'a>(voices: &'a [Voice], region: &str) -> Option<&'a Voice> {
    let near = |v: &&Voice| v.language.eq_ignore_ascii_case(region);
    voices.iter().find(near).or_else(|| voices.first())
}

#[cfg(windows)]
mod system {
    use super::Voice;
    use windows::core::{Result, HSTRING};
    use windows::Media::SpeechSynthesis::{SpeechSynthesizer, VoiceInformation};
    use windows::Storage::Streams::DataReader;

    fn spanish() -> Result<Vec<VoiceInformation>> {
        Ok(SpeechSynthesizer::AllVoices()?.into_iter().filter(|v| v.Language().is_ok_and(|l| l.to_string().to_lowercase().starts_with("es"))).collect())
    }

    pub fn voices() -> Vec<Voice> {
        let read = |v: &VoiceInformation| Some(Voice { name: v.DisplayName().ok()?.to_string(), language: v.Language().ok()?.to_string() });
        spanish().map(|all| all.iter().filter_map(read).collect()).unwrap_or_default()
    }

    pub fn region() -> String {
        use windows::Win32::Globalization::GetUserDefaultLocaleName;
        let mut name = [0u16; 85];
        let len = unsafe { GetUserDefaultLocaleName(&mut name) };
        String::from_utf16_lossy(&name[..(len.max(1) - 1) as usize])
    }

    /// El WAV de un texto con esa voz.
    pub fn speak(name: &str, text: &str) -> Result<Vec<u8>> {
        let synth = SpeechSynthesizer::new()?;
        if let Some(v) = spanish()?.iter().find(|v| v.DisplayName().is_ok_and(|n| n == name)) {
            synth.SetVoice(v)?;
        }
        let stream = synth.SynthesizeTextToStreamAsync(&HSTRING::from(text))?.join()?;
        let size = stream.Size()? as u32;
        let reader = DataReader::CreateDataReader(&stream.GetInputStreamAt(0)?)?;
        reader.LoadAsync(size)?.join()?;
        let mut wav = vec![0u8; size as usize];
        reader.ReadBytes(&mut wav)?;
        Ok(wav)
    }
}

#[cfg(not(windows))]
mod system {
    pub fn voices() -> Vec<super::Voice> {
        Vec::new()
    }
    pub fn region() -> String {
        String::new()
    }
    pub fn speak(_: &str, _: &str) -> Result<Vec<u8>, String> {
        Err("Solo en Windows.".into())
    }
}

pub use system::{region, voices};

pub fn speak(name: &str, text: &str) -> Result<Vec<u8>, String> {
    system::speak(name, text).map_err(|e| format!("La voz de Windows no pudo leerlo: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn de_fabrica_la_de_la_region_o_la_primera() {
        let v = |n: &str, l: &str| Voice { name: n.into(), language: l.into() };
        let all = [v("Pablo", "es-ES"), v("Sabina", "es-MX")];
        assert_eq!(pick(&all, "es-MX").unwrap().name, "Sabina");
        assert_eq!(pick(&all, "es-CO").unwrap().name, "Pablo");
        assert!(pick(&[], "es-CO").is_none());
    }

    /// Con las voces de este Windows, si tiene alguna en español.
    #[test]
    fn windows_devuelve_un_wav() {
        let all = voices();
        let Some(v) = pick(&all, &region()) else { return };
        let wav = speak(&v.name, "Hola, soy Alfred.").unwrap();
        assert!(wav.starts_with(b"RIFF") && wav.len() > 10_000, "{} bytes", wav.len());
    }
}
