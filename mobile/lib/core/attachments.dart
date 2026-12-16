/// Adjuntos: igual que `BLOCK_HEAD` en el hub (core/crates/server/src/attachments.rs) y en el escritorio.
const blockHead = '📎 Adjuntos (léelos antes de responder):';
const maxAttachments = 10;

class Attached {
  const Attached(this.path, this.name, {this.size});
  final String path;
  final String name;
  final int? size;
}

String _base(String p) => p.split(RegExp(r'[\\/]')).last;

/// El texto del mensaje con el bloque de adjuntos al final (Alfred lee las rutas del PC).
String withAttachments(String text, List<String> paths) =>
    paths.isEmpty ? text : '$text\n\n$blockHead\n${paths.map((p) => '- $p').join('\n')}';

/// Separa del mensaje el bloque de adjuntos, para pintar el texto y los archivos como fichas.
({String body, List<Attached> files}) parseAttachments(String text) {
  final i = text.lastIndexOf('\n\n$blockHead\n');
  if (i < 0) return (body: text, files: const []);
  final lines = text.substring(i + blockHead.length + 3).split('\n');
  if (!lines.every((l) => l.startsWith('- '))) return (body: text, files: const []);
  return (body: text.substring(0, i), files: [for (final l in lines) Attached(l.substring(2), _base(l.substring(2)))]);
}

String humanSize(int? bytes) {
  if (bytes == null) return '';
  if (bytes < 1024) return '$bytes B';
  if (bytes < 1024 * 1024) return '${(bytes / 1024).round()} KB';
  return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
}
