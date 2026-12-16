import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_foreground_task/flutter_foreground_task.dart';

import 'core/client.dart';
import 'core/controller.dart';
import 'core/store.dart';
import 'core/watch.dart';
import 'src/rust/frb_generated.dart';
import 'ui/chat_screen.dart';
import 'ui/home_screen.dart';
import 'ui/project_screen.dart';
import 'ui/pair_screen.dart';
import 'ui/theme.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await RustLib.init();
  // Avisos: el servicio que mantiene la conexión con el PC aunque la app esté cerrada.
  FlutterForegroundTask.initCommunicationPort();
  Watch.init();
  final pairing = await PairingStore().load();
  runApp(ExcubiaApp(initial: pairing));
}

class ExcubiaApp extends StatefulWidget {
  const ExcubiaApp({super.key, this.initial});
  final Pairing? initial;
  @override
  State<ExcubiaApp> createState() => _ExcubiaAppState();
}

class _ExcubiaAppState extends State<ExcubiaApp> with WidgetsBindingObserver {
  Conversation? _conversation;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    if (widget.initial != null) _open(widget.initial!);
    // Tocar un aviso abre su conversación.
    unawaited(listenAlertTaps((id) => _conversation?.open(id)));
  }

  // Con la app delante, el servicio no notifica: ya lo estás viendo.
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) => Watch.visible(state == AppLifecycleState.resumed);

  void _open(Pairing p) {
    _conversation?.dispose();
    _conversation = Conversation(ExcubiaClient(p))..start();
    unawaited(loadAlertsChoice());
  }

  Future<void> _forget() async {
    await PairingStore().clear();
    // Sin PC emparejado no hay a quién escuchar.
    await Watch.stop();
    alertsChoice.value = null;
    setState(() {
      _conversation?.dispose();
      _conversation = null;
    });
  }

  @override
  Widget build(BuildContext context) => MaterialApp(
        title: 'Excubia',
        debugShowCheckedModeBanner: false,
        theme: excubiaTheme(),
        home: _conversation == null
            ? PairScreen(onPaired: (p) => setState(() => _open(p)))
            : ListenableBuilder(
                listenable: _conversation!,
                // La lista es el inicio; una conversación abierta (o una nueva) se ve encima.
                // El tablero, encima de todo; si no, la conversación abierta; si no, la lista.
                builder: (_, _) => _conversation!.viewingProject != null
                    ? ProjectScreen(conversation: _conversation!)
                    : _conversation!.inChat
                        ? ChatScreen(conversation: _conversation!, onUnpair: _forget)
                        : HomeScreen(conversation: _conversation!, onUnpair: _forget),
              ),
      );

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _conversation?.dispose();
    super.dispose();
  }
}
