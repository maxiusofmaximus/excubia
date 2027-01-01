import 'dart:convert';
import 'dart:typed_data';

/// Un monitor del PC.
class PcMonitor {
  const PcMonitor({required this.id, required this.name, required this.width, required this.height, required this.primary});
  final int id, width, height;
  final String name;
  final bool primary;

  static PcMonitor of(Map<String, dynamic> j) => PcMonitor(
        id: (j['id'] as num?)?.toInt() ?? 0,
        name: '${j['name'] ?? 'Pantalla'}',
        width: (j['width'] as num?)?.toInt() ?? 0,
        height: (j['height'] as num?)?.toInt() ?? 0,
        primary: j['primary'] == true,
      );
}

/// Lo que llega mientras se mira: una imagen, un cambio de estado o el final.
class ScreenMessage {
  const ScreenMessage({this.n = 0, this.token = '', this.image, this.locked, this.error, this.ended = false});
  final int n;
  final String token;
  final Uint8List? image;
  final bool? locked;
  final String? error;
  final bool ended;

  /// Una línea del canal (`data: {...}`); `null` si no trae nada.
  static ScreenMessage? line(String line) {
    if (!line.startsWith('data:')) return null;
    final j = jsonDecode(line.substring(5));
    if (j is! Map<String, dynamic>) return null;
    final img = j['img'];
    return ScreenMessage(
      n: (j['n'] as num?)?.toInt() ?? 0,
      token: '${j['token'] ?? ''}',
      image: img is String ? base64Decode(img) : null,
      locked: j['locked'] as bool?,
      error: j['error'] as String?,
      ended: j['end'] != null,
    );
  }
}

/// Ancho que se pide: lo justo para el móvil, y todo el detalle al acercar.
int screenWidth({required double logicalWidth, required double pixelRatio, required double zoom, required int monitorWidth}) {
  final wanted = zoom > 1.4 ? monitorWidth : (logicalWidth * pixelRatio).round().clamp(960, 1600);
  return monitorWidth > 0 && wanted > monitorWidth ? monitorWidth : wanted;
}
