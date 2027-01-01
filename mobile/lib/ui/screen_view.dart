import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/client.dart';
import '../core/screen.dart';
import 'theme.dart';

/// Lo que necesita el visor; lo cumple `ExcubiaClient`.
abstract interface class ScreenFeed {
  Future<({bool on, List<PcMonitor> monitors})> screenInfo();
  Stream<ScreenMessage> screenLive(int monitor, int width);
  Future<void> screenAck(String token, int n);
}

const _awake = MethodChannel('excubia/pantalla');

/// La pantalla del PC, solo para ver: se acerca con dos dedos y se elige monitor.
class ScreenView extends StatefulWidget {
  const ScreenView({super.key, required this.feed});
  final ScreenFeed feed;
  @override
  State<ScreenView> createState() => _ScreenViewState();
}

class _ScreenViewState extends State<ScreenView> with WidgetsBindingObserver {
  final _zoom = TransformationController();
  StreamSubscription<ScreenMessage>? _sub;
  List<PcMonitor> _monitors = const [];
  PcMonitor? _monitor;
  Uint8List? _image;
  String? _problem;
  bool _locked = false, _loading = true, _acking = false;
  int _width = 0, _painted = 0, _tries = 0, _turn = 0;
  Timer? _later;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _zoom.addListener(_sharper);
    _keepAwake(true);
    unawaited(_open());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _turn++;
    _later?.cancel();
    unawaited(_sub?.cancel());
    _zoom.dispose();
    _keepAwake(false);
    super.dispose();
  }

  void _keepAwake(bool on) => unawaited(_awake.invokeMethod<void>('awake', on).catchError((Object _) {}));

  /// Con el móvil guardado no se sigue mirando.
  @override
  void didChangeAppLifecycleState(AppLifecycleState s) {
    if (s == AppLifecycleState.paused) {
      _stop();
    } else if (s == AppLifecycleState.resumed && _sub == null) {
      unawaited(_open());
    }
  }

  void _stop() {
    _turn++;
    _later?.cancel();
    unawaited(_sub?.cancel());
    _sub = null;
  }

  Future<void> _open() async {
    final turn = ++_turn;
    setState(() {
      _loading = true;
      _problem = null;
    });
    try {
      final info = await widget.feed.screenInfo();
      if (!mounted || turn != _turn) return;
      if (!info.on) return _fail('Está apagado. Enciéndelo en el PC: Excubia, «Móvil», «Ver esta pantalla en el móvil».');
      if (info.monitors.isEmpty) return _fail('El PC no encontró ninguna pantalla.');
      _monitors = info.monitors;
      _monitor = _monitors.where((m) => m.id == _monitor?.id).firstOrNull ?? _monitors.where((m) => m.primary).firstOrNull ?? _monitors.first;
      _watch();
    } on Object catch (e) {
      if (mounted && turn == _turn) _fail('$e');
    }
  }

  void _fail(String why) => setState(() {
        _loading = false;
        _problem = why;
      });

  int _wanted() {
    final view = MediaQuery.of(context);
    return screenWidth(
      logicalWidth: view.size.longestSide,
      pixelRatio: view.devicePixelRatio,
      zoom: _zoom.value.getMaxScaleOnAxis(),
      monitorWidth: _monitor?.width ?? 0,
    );
  }

  void _watch() {
    final turn = ++_turn;
    unawaited(_sub?.cancel());
    _width = _wanted();
    _painted = 0;
    _sub = widget.feed.screenLive(_monitor!.id, _width).listen(
      (m) => turn == _turn ? _got(m) : null,
      onError: (Object e) => turn == _turn ? _dropped('$e') : null,
      onDone: () => turn == _turn ? _dropped('Se cortó la conexión con el PC.') : null,
    );
  }

  void _got(ScreenMessage m) {
    if (m.ended) {
      _stop();
      return _fail('Cortado desde el PC.');
    }
    _tries = 0;
    setState(() {
      _loading = false;
      _problem = m.error;
      if (m.locked != null) _locked = m.locked!;
      if (m.image != null) {
        _image = m.image;
        _locked = false;
      }
    });
    _painted = m.n;
    unawaited(_ack(m.token));
  }

  /// Un solo aviso a la vez: con la red lenta se confirma lo último y el PC baja el ritmo.
  Future<void> _ack(String token) async {
    if (_acking) return;
    _acking = true;
    final turn = _turn;
    try {
      var told = -1;
      while (turn == _turn && told != _painted) {
        told = _painted;
        await widget.feed.screenAck(token, told);
      }
    } on Object catch (_) {
      // Si no llegó, lo dirá la siguiente imagen o el corte del canal.
    } finally {
      _acking = false;
    }
  }

  /// La red falla a ratos: se reintenta tres veces antes de decirlo.
  void _dropped(String why) {
    _sub = null;
    if (++_tries > 3) return _fail(why);
    setState(() => _loading = true);
    _later?.cancel();
    _later = Timer(Duration(seconds: _tries), () => unawaited(_open()));
  }

  /// Al acercar se pide todo el detalle, cuando el gesto se queda quieto.
  void _sharper() {
    if (_sub == null || _wanted() == _width) return;
    _later?.cancel();
    _later = Timer(const Duration(milliseconds: 500), () {
      if (mounted && _sub != null && _wanted() != _width) _watch();
    });
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        backgroundColor: Colors.black,
        appBar: AppBar(
          title: const Text('Pantalla del PC'),
          actions: [
            if (_monitors.length > 1)
              PopupMenuButton<PcMonitor>(
                icon: const Icon(Icons.monitor),
                tooltip: 'Elegir pantalla',
                onSelected: (m) {
                  setState(() {
                    _monitor = m;
                    _image = null;
                    _loading = true;
                  });
                  _zoom.value = Matrix4.identity();
                  _watch();
                },
                itemBuilder: (_) => [
                  for (final m in _monitors)
                    CheckedPopupMenuItem(value: m, checked: m.id == _monitor?.id, child: Text('${m.name}${m.primary ? ' (principal)' : ''} · ${m.width}×${m.height}')),
                ],
              ),
          ],
        ),
        body: SafeArea(child: _body()),
      );

  Widget _body() {
    if (_problem != null && _sub == null) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text(_problem!, textAlign: TextAlign.center),
            const SizedBox(height: 16),
            FilledButton(
              onPressed: () {
                _tries = 0;
                unawaited(_open());
              },
              child: const Text('Volver a intentar'),
            ),
          ]),
        ),
      );
    }
    final note = _locked
        ? 'El PC está bloqueado o pide permiso de administrador: esa pantalla no se puede ver desde aquí.'
        : _problem ?? (_loading && _image != null ? 'Conectando…' : null);
    return Stack(children: [
      if (_image == null)
        const Center(child: CircularProgressIndicator())
      else
        Positioned.fill(
          child: InteractiveViewer(
            transformationController: _zoom,
            maxScale: 8,
            child: Center(child: Image.memory(_image!, gaplessPlayback: true, fit: BoxFit.contain, width: double.infinity, height: double.infinity)),
          ),
        ),
      if (note != null)
        Positioned(
          left: 12,
          right: 12,
          bottom: 12,
          child: Container(padding: const EdgeInsets.all(12), color: Noche.raised, child: Text(note, textAlign: TextAlign.center)),
        ),
    ]);
  }
}

/// El cliente firmado, como fuente del visor.
class ClientScreen implements ScreenFeed {
  const ClientScreen(this.client);
  final ExcubiaClient client;
  @override
  Future<({bool on, List<PcMonitor> monitors})> screenInfo() => client.screenInfo();
  @override
  Stream<ScreenMessage> screenLive(int monitor, int width) => client.screenLive(monitor, width);
  @override
  Future<void> screenAck(String token, int n) => client.screenAck(token, n);
}
