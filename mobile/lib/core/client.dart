import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:excubia_movil/src/rust/api/pake_link.dart' as link;
import 'package:excubia_movil/src/rust/api/signing.dart' as signing;
import 'package:excubia_movil/src/rust/api/stream.dart' as stream;

import 'pake_pairing.dart';
import 'pinned_client.dart';
import 'screen.dart';
import 'session.dart';
import 'store.dart';
import 'attachments.dart';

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

/// Un proyecto: objetivo con las palabras de la persona, tablero y avance.
class ProjectInfo {
  const ProjectInfo({required this.folder, required this.name, required this.goal, required this.progress, required this.tasks, required this.forYou, required this.running, this.decided = const [], this.plan = false});
  factory ProjectInfo.fromJson(Map<String, dynamic> j) => ProjectInfo(
        folder: j['folder'] as String? ?? '',
        name: j['project'] as String? ?? '',
        goal: j['goal'] as String? ?? '',
        progress: (j['progress'] as num?)?.toInt() ?? 0,
        tasks: [
          for (final t in (j['tasks'] as List? ?? const []).whereType<Map<String, dynamic>>())
            (titulo: t['titulo'] as String? ?? '', estado: t['estado'] as String? ?? 'pendiente', conversationId: t['conversationId'] as String?),
        ],
        forYou: [
          for (final d in (j['forYou'] as List? ?? const []).whereType<Map<String, dynamic>>())
            (pregunta: d['pregunta'] as String? ?? '', conversationId: d['conversationId'] as String? ?? ''),
        ],
        running: j['running'] == true,
        plan: j['plan'] == true,
        decided: [
          for (final d in (j['decided'] as List? ?? const []).whereType<Map<String, dynamic>>())
            (pregunta: d['pregunta'] as String? ?? '', respuesta: d['respuesta'] as String? ?? '', fecha: d['fecha'] as String? ?? ''),
        ],
      );
  final String folder;
  final String name;
  final String goal;
  final int progress;
  final List<({String titulo, String estado, String? conversationId})> tasks;
  final List<({String pregunta, String conversationId})> forYou;
  final bool running;

  /// Modo plan: Alfred lee y pregunta, y no cambia nada hasta que se apruebe el plan.
  final bool plan;

  /// Decisiones tomadas en la carpeta; Alfred las recibe en cada turno.
  final List<({String pregunta, String respuesta, String fecha})> decided;
}

/// Una conversación del PC en la lista (como los chats), con su proyecto (carpeta).
class ConversationInfo {
  const ConversationInfo({required this.id, required this.title, required this.folder, required this.project, required this.pending, required this.running, this.last, this.approvals = 0, this.decisions = const [], this.ready = 0, this.general = false});
  factory ConversationInfo.fromJson(Map<String, dynamic> j) => ConversationInfo(
        id: j['id'] as String? ?? '',
        title: j['title'] as String? ?? '',
        folder: j['folder'] as String? ?? '',
        project: j['project'] as String? ?? '',
        pending: (j['pending'] as num?)?.toInt() ?? 0,
        running: j['running'] == true,
        last: j['last'] as String?,
        approvals: (j['approvals'] as num?)?.toInt() ?? 0,
        ready: (j['ready'] as num?)?.toInt() ?? 0,
        general: j['general'] == true,
        decisions: [
          for (final d in (j['decisions'] as List? ?? const []).whereType<Map<String, dynamic>>())
            Decision.fromJson(d),
        ],
      );
  final String id;
  final String title;
  final String folder;
  final String project;
  final int pending;
  final bool running;
  final String? last;

  /// Tarjetas de permiso que esperan en esta conversación.
  final int approvals;
  final List<Decision> decisions;

  /// Respuestas guardadas que Alfred aún no recibió.
  final int ready;

  /// Conversación sin carpeta (para hablar).
  final bool general;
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

  /// Dictado: manda la grabación (WAV) al PC, que la pasa a texto con su dictado local.
  Future<String> transcribe(List<int> wav) async {
    final a = await _post('/v1/transcribe', {'data': base64Encode(wav)});
    if (a.status == 401) throw const ClientException('El PC ya no reconoce este móvil: vuelve a emparejar.');
    if (a.status == 404) throw const ClientException('Actualiza Excubia en el PC para dictar desde el celular.');
    if (a.status == 422) throw ClientException((jsonDecode(a.body) as Map)['message']?.toString() ?? 'El PC no pudo pasar la voz a texto.');
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
    return ((jsonDecode(a.body) as Map)['text'] as String? ?? '').trim();
  }

  /// Una foto que Alfred enseñó. Su nombre es su contenido: no cambia, así que se pide una vez.
  Future<Uint8List> photo(String file) => _photos[file] ??= _photo(file)..ignore();
  final _photos = <String, Future<Uint8List>>{};

  Future<Uint8List> _photo(String file) async {
    try {
      final target = '/v1/photos/${Uri.encodeComponent(file)}';
      final a = await transport.requestBytes(
        addresses: pairing.addresses,
        pins: HostPins(primary: pairing.pin),
        method: 'GET',
        target: target,
        headers: _signed('GET', target, const []),
        body: const [],
      );
      if (a.status != 200) throw ClientException('El PC respondió ${a.status}.');
      return Uint8List.fromList(a.bytes);
    } catch (_) {
      _photos.remove(file);
      rethrow;
    }
  }

  /// Sube un adjunto al PC (se guarda en sus adjuntos) y devuelve su ruta allí.
  Future<Attached> uploadAttachment(String name, List<int> bytes) async {
    final a = await _post('/v1/attachments', {'name': name, 'data': base64Encode(bytes)});
    if (a.status == 401) throw const ClientException('El PC ya no reconoce este móvil: vuelve a emparejar.');
    if (a.status == 413) throw ClientException('«$name» es demasiado grande para adjuntarlo.');
    if (a.status == 422) throw ClientException((jsonDecode(a.body) as Map)['message']?.toString() ?? 'El PC no aceptó «$name».');
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
    final m = jsonDecode(a.body) as Map;
    return Attached(m['path'] as String, (m['name'] as String?) ?? name, size: (m['size'] as num?)?.toInt());
  }

  /// Escribir a Alfred en una conversación, o empezar una nueva en una carpeta concedida. Devuelve su id.
  Future<String> sendMessage(String text, {String? conversationId, String? folder}) async {
    final a = await _post('/v1/messages', {'text': text, 'conversationId': ?conversationId, 'folder': ?folder});
    if (a.status == 403) throw const ClientException('Esa carpeta no está concedida en el PC.');
    if (a.status == 409) throw ClientException(a.body.contains('busy') ? 'Alfred todavía está trabajando en esta conversación.' : 'Elige una carpeta para empezar.');
    if (a.status == 401) throw const ClientException('El PC ya no reconoce este móvil: vuelve a emparejar.');
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
    final decoded = jsonDecode(a.body);
    return decoded is Map && decoded['conversationId'] is String ? decoded['conversationId'] as String : (conversationId ?? '');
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

  /// Las conversaciones del PC y las carpetas concedidas (para empezar una nueva).
  Future<(List<ConversationInfo>, List<String>)> conversations() async {
    final a = await _get('/v1/conversations');
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
    final decoded = jsonDecode(a.body);
    final list = decoded is Map && decoded['conversations'] is List ? decoded['conversations'] as List : const [];
    final folders = decoded is Map && decoded['folders'] is List ? (decoded['folders'] as List).whereType<String>().toList() : <String>[];
    return ([for (final c in list.whereType<Map<String, dynamic>>()) ConversationInfo.fromJson(c)], folders);
  }

  Future<List<ProjectInfo>> projects() async {
    final a = await _get('/v1/projects');
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
    final decoded = jsonDecode(a.body);
    final list = decoded is Map && decoded['projects'] is List ? decoded['projects'] as List : const [];
    return [for (final p in list.whereType<Map<String, dynamic>>()) ProjectInfo.fromJson(p)];
  }

  /// Convertir una conversación en proyecto, con el objetivo en palabras de la persona.
  Future<void> makeProject(String conversationId, String goal) async {
    final a = await _post('/v1/conversations/${Uri.encodeComponent(conversationId)}/project', {'goal': goal});
    if (a.status == 409) throw const ClientException('Alfred todavía está trabajando en esta conversación.');
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
  }

  /// Lo ocurrido en una conversación.
  Future<List<Map<String, dynamic>>> history(String id) async {
    final a = await _get('/v1/conversations/${Uri.encodeComponent(id)}');
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
    final decoded = jsonDecode(a.body);
    final events = decoded is Map && decoded['events'] is List ? decoded['events'] as List : const [];
    return events.whereType<Map<String, dynamic>>().toList();
  }

  Future<void> stop(String id) async {
    final a = await _post('/v1/conversations/${Uri.encodeComponent(id)}/stop', const <String, Object>{});
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
  }

  /// Responder una decisión pendiente (se guarda; Alfred recibe las respuestas juntas). Devuelve false si
  /// ya estaba respondida.
  Future<bool> decide(String conversationId, String id, String text) async {
    final a = await _post('/v1/conversations/${Uri.encodeComponent(conversationId)}/decisions/${Uri.encodeComponent(id)}', {'text': text});
    if (a.status == 409) return false;
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
    return true;
  }

  /// Aprobar el plan del proyecto de la conversación: Alfred empieza allí.
  Future<void> approvePlan(String conversationId) async {
    final a = await _post('/v1/conversations/${Uri.encodeComponent(conversationId)}/plan', const <String, Object>{});
    if (a.status == 409) throw const ClientException('Alfred todavía está trabajando; apruébalo cuando termine.');
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
  }

  /// Mandar ya a Alfred las respuestas guardadas, aunque queden decisiones sin contestar.
  Future<void> sendAnswers(String conversationId) async {
    final a = await _post('/v1/conversations/${Uri.encodeComponent(conversationId)}/answers', const <String, Object>{});
    if (a.status == 409 && a.body.contains('busy')) throw const ClientException('Alfred todavía está trabajando; las recibe al terminar.');
    if (a.status >= 300 && a.status != 409) throw ClientException('El PC respondió ${a.status}.');
  }

  /// Traer a la carpeta lo que Alfred hizo en su copia separada. false: chocaba y Alfred lo resuelve.
  Future<bool> bringCopy(String conversationId) async {
    final a = await _post('/v1/conversations/${Uri.encodeComponent(conversationId)}/copy/bring', const <String, Object>{});
    if (a.status == 409) {
      final d = jsonDecode(a.body);
      throw ClientException(d is Map && d['message'] is String ? d['message'] as String : 'Espera a que Alfred termine.');
    }
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
    final d = jsonDecode(a.body);
    return d is Map && d['merged'] == true;
  }

  /// Archivar una conversación: sale de la lista; su archivo se guarda en el PC.
  Future<void> archive(String conversationId) async {
    final a = await _post('/v1/conversations/${Uri.encodeComponent(conversationId)}/archive', const <String, Object>{});
    if (a.status == 409) throw const ClientException('Espera a que Alfred termine para archivarla.');
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
  }

  /// Lo que costó el último turno, la conversación, hoy y este mes (precio de API equivalente).
  Future<Map<String, dynamic>> costs(String conversationId) async {
    final a = await _get('/v1/conversations/${Uri.encodeComponent(conversationId)}/costs');
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
    final d = jsonDecode(a.body);
    return d is Map<String, dynamic> ? d : const {};
  }

  /// Lo que Alfred sabe de ti (país, ciudad, moneda, idioma, notas). Con `profile`, lo cambia.
  Future<Map<String, String>> profile([Map<String, String>? profile]) async {
    final a = profile == null ? await _get('/v1/profile') : await _post('/v1/profile', profile);
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
    final d = jsonDecode(a.body);
    return d is Map ? {for (final e in d.entries) if (e.value is String) e.key as String: e.value as String} : {};
  }

  /// Retirar lo que espera en cola (escrito mientras Alfred trabajaba).
  Future<void> removeRule(String folder, String rule) async {
    final a = await _post('/v1/rules/remove', <String, Object>{'folder': folder, 'rule': rule});
    if (a.status == 404) throw ClientException('actualiza Excubia en el PC.');
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
  }

  Future<void> clearQueue(String conversationId) async {
    final a = await _post('/v1/conversations/${Uri.encodeComponent(conversationId)}/queue/clear', const <String, Object>{});
    if (a.status >= 300 && a.status != 409) throw ClientException('El PC respondió ${a.status}.');
  }

  /// Quitar una decisión que sobra. Devuelve false si ya no estaba pendiente.
  Future<bool> dismiss(String conversationId, String id) async {
    final a = await _post('/v1/conversations/${Uri.encodeComponent(conversationId)}/decisions/${Uri.encodeComponent(id)}/dismiss', const <String, Object>{});
    if (a.status == 409) return false;
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
    return true;
  }

  /// Devuelve false si otra persona (o el escritorio) ya la había respondido.
  Future<bool> answer(String id, {required bool allow, bool always = false, Map<String, String>? edit}) async {
    final a = await _post('/v1/approvals/${Uri.encodeComponent(id)}', {'allow': allow, 'always': always, 'edit': ?edit});
    if (a.status == 409) return false;
    if (a.status >= 300) throw ClientException('El PC respondió ${a.status}.');
    return true;
  }

  /// Si el PC deja ver su pantalla y qué monitores tiene.
  Future<({bool on, List<PcMonitor> monitors})> screenInfo() async {
    final a = await _get('/v1/screen');
    if (a.status == 404) throw ClientException('El Excubia del PC es anterior: actualízalo para ver su pantalla.');
    if (a.status != 200) throw ClientException('El PC respondió ${a.status}.');
    final j = jsonDecode(a.body) as Map<String, dynamic>;
    return (on: j['on'] == true, monitors: [for (final m in (j['monitors'] as List? ?? const [])) PcMonitor.of(m as Map<String, dynamic>)]);
  }

  /// La pantalla en directo. Termina si se corta la conexión.
  Stream<ScreenMessage> screenLive(int monitor, int width) async* {
    final target = '/v1/screen/live?monitor=$monitor&width=$width';
    final lines = transport.eventLines(
      addresses: pairing.addresses,
      pins: HostPins(primary: pairing.pin),
      target: target,
      headers: _signed('GET', target, const []),
    );
    await for (final line in lines) {
      final m = ScreenMessage.line(line);
      if (m != null) yield m;
    }
  }

  /// «Ya pinté hasta aquí». Va sin firma: el pase solo lo conoce quien recibe la imagen.
  Future<void> screenAck(String token, int n) => transport.request(
        addresses: pairing.addresses,
        pins: HostPins(primary: pairing.pin),
        method: 'POST',
        target: '/v1/screen/ack/$token/$n',
        headers: const {},
        body: const [],
      );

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
