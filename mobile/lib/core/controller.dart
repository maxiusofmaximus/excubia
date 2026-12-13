import 'dart:async';

import 'package:flutter/foundation.dart';

import 'client.dart';
import 'session.dart';

enum Link { connecting, live, offline }

/// Mantiene la conversación al día: se conecta, y si se corta, vuelve a intentarlo.
/// Cada conexión trae la conversación desde el principio, así que el estado se rehace entero.
class Conversation extends ChangeNotifier {
  Conversation(this.client);
  final ExcubiaClient client;

  Session session = const Session();
  Link link = Link.connecting;
  String? lastError;
  StreamSubscription<Map<String, dynamic>>? _sub;
  Timer? _retry;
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
          session = const Session();
          fresh = false;
          _attempt = 0;
        }
        link = Link.live;
        session = reduce(session, event);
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

  /// Carpeta elegida en el móvil para el próximo mensaje; sin ella, la de la conversación.
  String? nextFolder;

  void chooseFolder(String folder) {
    nextFolder = folder;
    notifyListeners();
  }

  Future<String?> send(String text) async {
    try {
      await client.sendMessage(text, folder: nextFolder);
      nextFolder = null;
      return null;
    } on Object catch (e) {
      return e.toString();
    }
  }

  Future<List<Project>> projects() => client.projects();

  Future<String?> openProject(String folder) async {
    try {
      await client.selectProject(folder);
      nextFolder = null;
      return null;
    } on Object catch (e) {
      return e.toString();
    }
  }

  Future<String?> decide(String id, String text) async {
    try {
      final ok = await client.decide(id, text);
      return ok ? null : 'Esa decisión ya estaba respondida.';
    } on Object catch (e) {
      return e.toString();
    }
  }

  Future<String?> dismiss(String id) async {
    try {
      final ok = await client.dismiss(id);
      return ok ? null : 'Esa decisión ya no estaba pendiente.';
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

  Future<String?> answer(String id, {required bool allow, bool always = false}) async {
    try {
      final ok = await client.answer(id, allow: allow, always: always);
      return ok ? null : 'Ya se había respondido desde otro sitio.';
    } on Object catch (e) {
      return e.toString();
    }
  }

  @override
  void dispose() {
    _closed = true;
    _retry?.cancel();
    _sub?.cancel();
    super.dispose();
  }
}
