import 'dart:async';
import 'dart:convert';

import 'package:excubia_movil/src/rust/api/pake_link.dart' as link;
import 'package:excubia_movil/src/rust/api/signing.dart' as signing;
import 'package:excubia_movil/src/rust/api/stream.dart' as stream;

import 'pake_pairing.dart';
import 'pinned_client.dart';
import 'store.dart';

class ClientException implements Exception {
  const ClientException(this.message);
  final String message;
  @override
  String toString() => message;
}

/// Lo que lee el QR del escritorio (enlace v3: código, huella del PC y sus direcciones).
class Offer {
  const Offer({required this.code, required this.pin, required this.addresses});
  final String code;
  final String pin;
  final List<String> addresses;

  static Offer? parse(String uri) {
    final parsed = link.parsePakeLink(uri: uri.trim()).link;
    if (parsed == null) return null;
    return Offer(code: parsed.code, pin: parsed.host, addresses: parsed.addresses);
  }
}

/// Emparejar: el código prueba que es tu PC; el PC guarda la clave pública de este móvil.
Future<Pairing> pair({
  required List<String> addresses,
  required String code,
  String? expectedPin,
  PinnedClient transport = const RustPinnedClient(),
}) async {
  if (addresses.isEmpty) throw const ClientException('Falta la dirección del PC.');
  final key = signing.generateDeviceKey();
  final result = await transport.pakePair(
    addresses: addresses,
    code: code.trim().toUpperCase(),
    devicePublicKey: key.publicKeyB64,
    expectedHost: expectedPin,
  );
  return switch (result) {
    PakePaired(:final deviceId, :final recoveryCode, :final pin, :final address) => Pairing(
        addresses: [address, ...addresses.where((a) => a != address)],
        pin: pin,
        deviceId: deviceId,
        privateKey: key.privateKeyB64,
        recoveryCode: recoveryCode,
      ),
    PakeRefused(:final message) => throw ClientException(message),
  };
}

/// Un proyecto del PC en la lista (como los chats).
class Project {
  const Project({required this.folder, required this.name, required this.pending, required this.running, required this.current, this.last});
  factory Project.fromJson(Map<String, dynamic> j) => Project(
        folder: j['folder'] as String? ?? '',
        name: j['name'] as String? ?? '',
        pending: (j['pending'] as num?)?.toInt() ?? 0,
        running: j['running'] == true,
        current: j['current'] == true,
        last: j['last'] as String?,
      );
  final String folder;
  final String name;
  final int pending;
  final bool running;
  final bool current;
  final String? last;
}

/// Peticiones firmadas al PC emparejado.
class ExcubiaClient {
  ExcubiaClient(this.pairing, {this.transport = const RustPinnedClient()});
  Pairing pairing;
  final PinnedClient transport;

  Map<String, String> _signed(String method, String target, List<int> body) {
    final h = signing.signRequest(privateKeyB64: pairing.privateKey, method: method, target: target, body: body);
    if (h == null) throw const ClientException('La clave de este móvil no es válida: vuelve a emparejar.');
    return {
      'X-Excubia-Device': pairing.deviceId,
      'X-Excubia-Timestamp': '${h.timestamp}',
      'X-Excubia-Nonce': h.nonce,
      'X-Excubia-Signature': h.signature,
      'Content-Type': 'application/json',
    };
  }

  Future<PinnedAnswer> _post(String target, Object payload) async {
    final body = utf8.encode(jsonEncode(payload));
    final answer = await transport.request(
      addresses: pairing.addresses,
      pins: HostPins(primary: pairing.pin),
      method: 'POST',
      target: target,
      headers: _signed('POST', target, body),
      body: body,
    );
    pairing = pairing.preferring(answer.address);
    return answer;
  }

  Future<void> sendMessage(String text, {String? folder}) async {
    final a = await _post('/v1/messages', {'text': text, 'folder': ?folder});
    if (a.status == 403) throw const ClientException('Esa carpeta no está concedida en el PC.');
    if (a.status == 409) throw const ClientException('Elige primero una carpeta en el escritorio.');
    if (a.status == 401) throw const ClientException('El PC ya no reconoce este móvil: vuelve a emparejar.');
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
  }

  Future<PinnedAnswer> _get(String target) async {
    final answer = await transport.request(
      addresses: pairing.addresses,
      pins: HostPins(primary: pairing.pin),
      method: 'GET',
      target: target,
      headers: _signed('GET', target, const []),
      body: const [],
    );
    pairing = pairing.preferring(answer.address);
    return answer;
  }

  /// Los proyectos del PC, con las decisiones que esperan respuesta.
  Future<List<Project>> projects() async {
    final a = await _get('/v1/projects');
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
    final decoded = jsonDecode(a.body);
    final list = decoded is Map && decoded['projects'] is List ? decoded['projects'] as List : const [];
    return [for (final p in list.whereType<Map<String, dynamic>>()) Project.fromJson(p)];
  }

  /// Mirar otro proyecto (en el móvil y en el PC).
  Future<void> selectProject(String folder) async {
    final a = await _post('/v1/projects/select', {'folder': folder});
    if (a.status == 403) throw const ClientException('Esa carpeta no está concedida en el PC.');
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
  }

  /// Responder una decisión pendiente. Devuelve false si ya estaba respondida.
  Future<bool> decide(String id, String text) async {
    final a = await _post('/v1/decisions/${Uri.encodeComponent(id)}', {'text': text});
    if (a.status == 409) {
      final msg = a.body;
      if (msg.contains('trabajando')) throw const ClientException('Alfred está trabajando en otro proyecto; espera a que termine.');
      return false;
    }
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
    return true;
  }

  /// Quitar una decisión que sobra. Devuelve false si ya no estaba pendiente.
  Future<bool> dismiss(String id) async {
    final a = await _post('/v1/decisions/${Uri.encodeComponent(id)}/dismiss', const <String, Object>{});
    if (a.status == 409) return false;
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
    return true;
  }

  /// Devuelve false si otra persona (o el escritorio) ya la había respondido.
  Future<bool> answer(String id, {required bool allow, bool always = false}) async {
    final a = await _post('/v1/approvals/${Uri.encodeComponent(id)}', {'allow': allow, 'always': always});
    if (a.status == 409) return false;
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
    return true;
  }

  /// La conversación desde el principio y lo que vaya llegando. Termina si se corta la conexión.
  Stream<Map<String, dynamic>> events() async* {
    const target = '/v1/events';
    final decoder = stream.newStreamDecoder();
    final lines = transport.eventLines(
      addresses: pairing.addresses,
      pins: HostPins(primary: pairing.pin),
      target: target,
      headers: _signed('GET', target, const []),
    );
    await for (final line in lines) {
      final data = decoder.pushLine(line: line);
      if (data == null) continue;
      final decoded = jsonDecode(data);
      if (decoded is Map<String, dynamic>) yield decoded;
    }
  }
}
