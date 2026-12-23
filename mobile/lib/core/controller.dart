import 'dart:async';

import 'package:flutter/foundation.dart';

import 'client.dart';
import 'session.dart';
import 'attachments.dart';

enum Link { connecting, live, offline }

/// Excubia en el móvil: una conexión con el PC, la lista de conversaciones y la que tiene abierta ESTE
/// móvil. Lo que se abra aquí no cambia lo que ve el PC; los eventos en directo traen su conversationId y
/// solo se pintan los de la conversación abierta.
class Conversation extends ChangeNotifier {
  Conversation(this.client);
  final ExcubiaClient client;

  /// La conversación abierta (o la nueva que se está escribiendo).
  Session session = const Session();
  Link link = Link.connecting;
  String? lastError;

  /// Id de la conversación abierta; null = en la lista, o empezando una nueva en [newFolder].
  String? openId;

  /// Carpeta de una conversación nueva (todavía sin id hasta el primer mensaje).
  String? newFolder;

  List<ConversationInfo> list = const [];
  List<String> folders = const [];
  List<ProjectInfo> projects = const [];

  /// Carpeta del proyecto que se mira (pantalla del tablero), o null.
  String? viewingProject;

  static String _k(String f) => f.replaceAll(RegExp(r'[\\/]+$'), '').toLowerCase();
  ProjectInfo? projectOf(String? folder) => folder == null ? null : projects.where((p) => _k(p.folder) == _k(folder)).firstOrNull;

  void viewProject(String? folder) {
    viewingProject = folder;
    notifyListeners();
  }

  Future<String?> makeProject(String goal) async {
    final id = openId;
    if (id == null) return 'Abre la conversación primero.';
    try {
      await client.makeProject(id, goal);
      return null;
    } on Object catch (e) {
      return e.toString();
    }
  }

  bool get inChat => openId != null || newFolder != null;

  StreamSubscription<Map<String, dynamic>>? _sub;
  Timer? _retry;
  Timer? _refresh;
  bool _closed = false;
  int _attempt = 0;

  void start() => _connect();

  void _connect() {
    if (_closed) return;
    link = Link.connecting;
    notifyListeners();
    var fresh = true;
    _sub = client.events().listen(
      (event) {
        if (fresh) {
          fresh = false;
          _attempt = 0;
          link = Link.live;
          // Al (re)conectar: la lista y, si hay una abierta, su historial al día.
          unawaited(refreshList());
          final id = openId;
          if (id != null) unawaited(open(id));
        }
        final cid = event['conversationId'];
        if (cid == null || cid == openId) session = reduce(session, event);
        if (cid != null && cid == openId && event['type'] == 'done') unawaited(_loadCosts(cid));
        if (cid != null || event['type'] == 'conversation' || event['type'] == 'project') _scheduleRefresh();
        notifyListeners();
      },
      onError: (Object e) => _lost(e),
      onDone: () => _lost(null),
      cancelOnError: true,
    );
  }

  void _lost(Object? error) {
    if (_closed) return;
    lastError = error?.toString();
    link = Link.offline;
    notifyListeners();
    _attempt++;
    final wait = Duration(seconds: [2, 4, 8, 15, 30][_attempt.clamp(1, 5) - 1]);
    _retry = Timer(wait, _connect);
  }

  void reconnectNow() {
    _retry?.cancel();
    _sub?.cancel();
    _connect();
  }

  void _scheduleRefresh() {
    _refresh?.cancel();
    _refresh = Timer(const Duration(milliseconds: 600), () => unawaited(refreshList()));
  }

  Future<void> refreshList() async {
    try {
      final (l, f) = await client.conversations();
      list = l;
      folders = f;
      projects = await client.projects();
      notifyListeners();
    } on Object catch (e) {
      lastError = e.toString();
    }
  }

  /// Abrir una conversación: su historial y, después, lo que llegue en directo.
  Future<void> open(String id) async {
    viewingProject = null;
    openId = id;
    newFolder = null;
    costs = null;
    session = Session(grants: session.grants, permits: session.permits);
    notifyListeners();
    try {
      final past = await client.history(id);
      if (openId != id) return;
      var s = Session(grants: session.grants, permits: session.permits);
      for (final e in past) {
        s = reduce(s, e);
      }
      session = s;
      notifyListeners();
      unawaited(_loadCosts(id));
    } on Object catch (e) {
      lastError = e.toString();
    }
  }

  /// Lo que costó la conversación abierta (null si aún no hay turnos con coste).
  Map<String, dynamic>? costs;

  Future<void> _loadCosts(String id) async {
    try {
      final c = await client.costs(id);
      if (openId != id) return;
      costs = c;
      notifyListeners();
    } on Object catch (_) {
      // Sin coste no pasa nada: la línea simplemente no se muestra.
    }
  }

  Future<String?> bringCopy() async {
    final id = openId;
    if (id == null) return null;
    try {
      return await client.bringCopy(id)
          ? 'Cambios traídos a tu carpeta; la copia se quitó.'
          : 'Chocan con los cambios de tu carpeta. No se tocó nada: Alfred los resuelve en su copia.';
    } on Object catch (e) {
      return e.toString();
    }
  }

  /// Archivar la conversación abierta y volver a la lista.
  Future<String?> archiveOpen() async {
    final id = openId;
    if (id == null) return null;
    try {
      await client.archive(id);
      close();
      return 'Conversación archivada.';
    } on Object catch (e) {
      return e.toString();
    }
  }

  Future<Map<String, String>?> profile([Map<String, String>? p]) async {
    try {
      return await client.profile(p);
    } on Object catch (e) {
      lastError = e.toString();
      return null;
    }
  }

  /// Empezar una conversación nueva en una carpeta concedida.
  void startNew(String folder) {
    openId = null;
    newFolder = folder;
    session = Session(grants: session.grants, permits: session.permits, folder: folder);
    notifyListeners();
  }

  /// Volver a la lista.
  void close() {
    openId = null;
    newFolder = null;
    session = Session(grants: session.grants, permits: session.permits);
    notifyListeners();
    unawaited(refreshList());
  }

  /// Pasa a texto lo dictado (en el PC); devuelve el texto o el error para mostrar.
  Future<(String?, String?)> transcribe(List<int> wav) async {
    try {
      return (await client.transcribe(wav), null);
    } on Object catch (e) {
      return (null, e.toString());
    }
  }

  /// Sube un adjunto al PC; devuelve el adjunto o el error para mostrar.
  Future<(Attached?, String?)> upload(String name, List<int> bytes) async {
    try {
      return (await client.uploadAttachment(name, bytes), null);
    } on Object catch (e) {
      return (null, e.toString());
    }
  }

  Future<String?> send(String text) async {
    try {
      final id = await client.sendMessage(text, conversationId: openId, folder: openId == null ? newFolder : null);
      if (openId == null && id.isNotEmpty) await open(id);
      return null;
    } on Object catch (e) {
      return e.toString();
    }
  }

  Future<String?> stop() async {
    final id = openId;
    if (id == null) return null;
    try {
      await client.stop(id);
      return null;
    } on Object catch (e) {
      return e.toString();
    }
  }

  Future<String?> decide(String id, String text, {String? conversationId}) async {
    final cid = conversationId ?? openId;
    if (cid == null) return 'Abre la conversación primero.';
    try {
      final ok = await client.decide(cid, id, text);
      unawaited(refreshList());
      return ok ? null : 'Esa decisión ya estaba respondida.';
    } on Object catch (e) {
      return e.toString();
    }
  }

  Future<String?> dismiss(String id, {String? conversationId}) async {
    final cid = conversationId ?? openId;
    if (cid == null) return 'Abre la conversación primero.';
    try {
      final ok = await client.dismiss(cid, id);
      unawaited(refreshList());
      return ok ? null : 'Esa decisión ya no estaba pendiente.';
    } on Object catch (e) {
      return e.toString();
    }
  }

  /// Aprobar el plan de un proyecto: Alfred empieza en su conversación más reciente.
  Future<String?> approvePlan(String folder) async {
    String norm(String f) => f.replaceAll(RegExp(r'[\\/]+$'), '').toLowerCase();
    final conv = list.where((x) => norm(x.folder) == norm(folder)).firstOrNull;
    if (conv == null) return 'Este proyecto no tiene conversaciones.';
    if (conv.running) return 'Alfred todavía está trabajando; apruébalo cuando termine.';
    try {
      await client.approvePlan(conv.id);
      unawaited(refreshList());
      return null;
    } on Object catch (e) {
      return e.toString();
    }
  }

  /// Mandar ya las respuestas guardadas de una conversación.
  Future<String?> sendAnswers(String conversationId) async {
    try {
      await client.sendAnswers(conversationId);
      unawaited(refreshList());
      return null;
    } on Object catch (e) {
      return e.toString();
    }
  }

  /// Retirar un «permitir siempre»; la lista se actualiza cuando el PC lo confirma.
  Future<String?> removeRule(String folder, String rule) async {
    try {
      await client.removeRule(folder, rule);
      return null;
    } on Object catch (e) {
      return e.toString();
    }
  }

  Future<String?> clearQueue(String conversationId) async {
    try {
      await client.clearQueue(conversationId);
      return null;
    } on Object catch (e) {
      return e.toString();
    }
  }

  /// Decisiones dejadas para después: van al final de la cola.
  final List<String> later = [];

  void postpone(String id) {
    later
      ..remove(id)
      ..add(id);
    notifyListeners();
  }

  Future<String?> answer(String id, {required bool allow, bool always = false, Map<String, String>? edit}) async {
    try {
      final ok = await client.answer(id, allow: allow, always: always, edit: edit);
      return ok ? null : 'Ya se había respondido desde otro sitio.';
    } on Object catch (e) {
      return e.toString();
    }
  }

  @override
  void dispose() {
    _closed = true;
    _retry?.cancel();
    _refresh?.cancel();
    _sub?.cancel();
    super.dispose();
  }
}
