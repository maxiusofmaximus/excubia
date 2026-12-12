//! Lector de eventos en directo (SSE) para Dart: Dart tiene el socket y las líneas; Rust junta cada
//! mensaje. En el Excubia nuevo cada mensaje es un evento del agente en JSON, que Dart interpreta.

use crate::sse::SseParser;

#[flutter_rust_bridge::frb(opaque)]
pub struct StreamDecoder {
    parser: SseParser,
}

#[flutter_rust_bridge::frb(sync)]
pub fn new_stream_decoder() -> StreamDecoder {
    StreamDecoder { parser: SseParser::default() }
}

impl StreamDecoder {
    /// Devuelve el JSON de un mensaje completo, o nada si aún falta.
    #[flutter_rust_bridge::frb(sync)]
    pub fn push_line(&mut self, line: String) -> Option<String> {
        let frame = self.parser.accept(&line)?;
        (!frame.data.trim().is_empty()).then_some(frame.data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_message_comes_out_whole() {
        let mut d = new_stream_decoder();
        assert_eq!(d.push_line(r#"data: {"type":"text","text":"hola"}"#.into()), None);
        assert_eq!(d.push_line(String::new()).as_deref(), Some(r#"{"type":"text","text":"hola"}"#));
        assert_eq!(d.push_line(": keep-alive".into()), None);
        assert_eq!(d.push_line(String::new()), None);
    }
}
