import 'dart:async';

import 'package:flutter/foundation.dart';

import 'package:flutter_foreground_task/flutter_foreground_task.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

import '../src/rust/frb_generated.dart';
import 'alerts.dart';
import 'client.dart';
import 'store.dart';

/// Avisos en el celular sin Google ni claves: un servicio en primer plano de Android mantiene su propia
/// conexión con el PC (aunque cierres la app) y avisa con notificaciones locales de lo mismo que el PC.
/// Android exige un aviso fijo mientras el servicio corre: dice la verdad (atento / sin conexión).
class Watch {
  static const _live = 'Te avisa cuando Alfred termine o te necesite.';
  static const _offline = 'Sin conexión con el PC. Reintentando…';

  static void init() => FlutterForegroundTask.init(
        androidNotificationOptions: AndroidNotificationOptions(
          channelId: 'excubia_atento',
          channelName: 'Excubia atento al PC',
          channelDescription: 'El aviso fijo que Android exige para que Excubia pueda avisarte.',
          channelImportance: NotificationChannelImportance.MIN,
          priority: NotificationPriority.MIN,
          onlyAlertOnce: true,
        ),
        iosNotificationOptions: const IOSNotificationOptions(showNotification: false),
        foregroundTaskOptions: ForegroundTaskOptions(
          eventAction: ForegroundTaskEventAction.nothing(),
          autoRunOnBoot: true,
          autoRunOnMyPackageReplaced: true,
          allowWifiLock: true,
        ),
      );

  static Future<bool> get running => FlutterForegroundTask.isRunningService;

  /// Pide el permiso de notificaciones (Android 13+) y arranca el servicio. Devuelve el motivo si no se pudo.
  static Future<String?> start() async {
    if (await FlutterForegroundTask.checkNotificationPermission() != NotificationPermission.granted &&
        await FlutterForegroundTask.requestNotificationPermission() != NotificationPermission.granted) {
      return 'Sin permiso de notificaciones no puedo avisarte. Puedes darlo en los ajustes de Android › Apps › Excubia › Notificaciones.';
    }
    if (await running) return null;
    final r = await FlutterForegroundTask.startService(
      serviceId: 7,
      serviceTypes: [ForegroundServiceTypes.remoteMessaging],
      notificationTitle: 'Excubia está atento a tu PC',
      notificationText: _live,
      callback: watchCallback,
    );
    return r is ServiceRequestFailure ? 'No pude activar los avisos: ${r.error}' : null;
  }

  static Future<void> stop() async {
    await FlutterForegroundTask.stopService();
  }

  /// Con la app delante no se notifica (ya lo estás viendo).
  static void visible(bool v) => FlutterForegroundTask.sendDataToTask(v ? 'visible' : 'oculta');
}

final _notes = FlutterLocalNotificationsPlugin();
const _settings = InitializationSettings(android: AndroidInitializationSettings('@mipmap/ic_launcher'));

/// En la app: tocar un aviso abre su conversación (también si el aviso arrancó la app).
Future<void> listenAlertTaps(void Function(String conversationId) open) async {
  await _notes.initialize(
    settings: _settings,
    onDidReceiveNotificationResponse: (r) {
      final cid = r.payload;
      if (cid != null && cid.isNotEmpty) open(cid);
    },
  );
  final launch = await _notes.getNotificationAppLaunchDetails();
  final cid = launch?.notificationResponse?.payload;
  if (launch?.didNotificationLaunchApp == true && cid != null && cid.isNotEmpty) open(cid);
}

@pragma('vm:entry-point')
void watchCallback() => FlutterForegroundTask.setTaskHandler(_Watcher());

class _Watcher extends TaskHandler {
  final _alerts = Alerts();
  final _titles = <String, String>{};
  ExcubiaClient? _client;
  StreamSubscription<Map<String, dynamic>>? _sub;
  Timer? _retry;
  int _attempt = 0;
  bool _visible = false;
  bool? _live;
  bool _stopped = false;

  @override
  Future<void> onStart(DateTime timestamp, TaskStarter starter) async {
    await RustLib.init();
    final pairing = await PairingStore().load();
    if (pairing == null) {
      await FlutterForegroundTask.stopService();
      return;
    }
    await _notes.initialize(settings: _settings);
    _client = ExcubiaClient(pairing);
    _connect();
  }

  void _connect() {
    final client = _client;
    if (_stopped || client == null) return;
    var fresh = true;
    _sub = client.events().listen(
      (e) {
        if (fresh) {
          fresh = false;
          _attempt = 0;
          _status(true);
          unawaited(_loadTitles());
        }
        final a = _alerts.notice(e);
        if (a != null && !_visible) unawaited(_show(a));
      },
      onError: (Object _) => _lost(),
      onDone: _lost,
      cancelOnError: true,
    );
  }

  void _lost() {
    if (_stopped) return;
    _status(false);
    _attempt++;
    _retry = Timer(Duration(seconds: [2, 5, 10, 20, 30, 60][(_attempt - 1).clamp(0, 5)]), _connect);
  }

  void _status(bool live) {
    if (_live == live) return;
    _live = live;
    unawaited(FlutterForegroundTask.updateService(notificationText: live ? Watch._live : Watch._offline));
  }

  Future<void> _loadTitles() async {
    try {
      final (list, _) = await _client!.conversations();
      for (final c in list) {
        _titles[c.id] = c.title;
      }
    } on Object {
      // Sin títulos el aviso sale igual.
    }
  }

  Future<void> _show(Alert a) async {
    if (!_titles.containsKey(a.conversationId)) await _loadTitles();
    final title = _titles[a.conversationId];
    await _notes.show(
      id: a.conversationId.hashCode & 0x7fffffff,
      title: a.head,
      body: a.body,
      payload: a.conversationId,
      notificationDetails: NotificationDetails(
        android: AndroidNotificationDetails(
          'alfred',
          'Alfred',
          channelDescription: 'Cuando Alfred termina, pide permiso o te necesita.',
          importance: Importance.high,
          priority: Priority.high,
          subText: title == null || title.isEmpty ? null : title,
        ),
      ),
    );
  }

  @override
  void onRepeatEvent(DateTime timestamp) {}

  @override
  void onReceiveData(Object data) => _visible = data == 'visible';

  @override
  void onNotificationPressed() => FlutterForegroundTask.launchApp();

  @override
  Future<void> onDestroy(DateTime timestamp, bool isTimeout) async {
    _stopped = true;
    _retry?.cancel();
    await _sub?.cancel();
  }
}

/// Lo que la persona eligió: null = aún no lo decidió (se le ofrece una vez), true = avisos activos, false = no.
final alertsChoice = ValueNotifier<bool?>(null);
const _declinedKey = 'avisos_rechazados';

Future<void> loadAlertsChoice() async {
  if (await Watch.running) {
    alertsChoice.value = true;
    Watch.visible(true);
    return;
  }
  alertsChoice.value = await FlutterForegroundTask.getData<bool>(key: _declinedKey) == true ? false : null;
}

/// Activa o quita los avisos; devuelve el motivo si no se pudo.
Future<String?> setAlerts(bool on) async {
  if (!on) {
    await Watch.stop();
    await FlutterForegroundTask.saveData(key: _declinedKey, value: true);
    alertsChoice.value = false;
    return null;
  }
  final err = await Watch.start();
  if (err == null) {
    await FlutterForegroundTask.removeData(key: _declinedKey);
    Watch.visible(true);
  }
  alertsChoice.value = err == null ? true : alertsChoice.value;
  return err;
}
