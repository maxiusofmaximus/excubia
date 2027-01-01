import 'dart:async';
import 'dart:convert';

import 'package:excubia_movil/core/screen.dart';
import 'package:excubia_movil/ui/screen_view.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

const _pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

class _Feed implements ScreenFeed {
  bool on = true;
  final acks = <int>[];
  final opened = <(int, int)>[];
  late StreamController<ScreenMessage> live;
  bool left = false;

  @override
  Future<({bool on, List<PcMonitor> monitors})> screenInfo() async => (
        on: on,
        monitors: const [
          PcMonitor(id: 1, name: 'Pantalla 1', width: 2560, height: 1440, primary: false),
          PcMonitor(id: 2, name: 'Pantalla 2', width: 1920, height: 1080, primary: true),
        ],
      );
  @override
  Stream<ScreenMessage> screenLive(int monitor, int width) {
    opened.add((monitor, width));
    live = StreamController<ScreenMessage>(onCancel: () => left = true);
    return live.stream;
  }

  @override
  Future<void> screenAck(String token, int n) async => acks.add(n);

  void send(Map<String, Object?> j) => live.add(ScreenMessage.line('data: ${jsonEncode({'token': 't', ...j})}')!);
}

void main() {
  test('las líneas del canal', () {
    expect(ScreenMessage.line(''), isNull);
    expect(ScreenMessage.line(': sigo'), isNull);
    final m = ScreenMessage.line('data: {"n":4,"token":"x","img":"$_pixel"}')!;
    expect((m.n, m.token, m.image!.isNotEmpty, m.ended), (4, 'x', true, false));
    expect(ScreenMessage.line('data: {"end":"cortado"}')!.ended, isTrue);
  });

  test('se pide lo justo para el móvil y todo el detalle al acercar', () {
    int ask(double zoom, int monitor) => screenWidth(logicalWidth: 800, pixelRatio: 3, zoom: zoom, monitorWidth: monitor);
    expect(ask(1, 2560), 1600);
    expect(ask(3, 2560), 2560);
    expect(ask(1, 1366), 1366);
  });

  testWidgets('apagado en el PC: dice dónde encenderlo y no mira', (t) async {
    final feed = _Feed()..on = false;
    await t.pumpWidget(MaterialApp(home: ScreenView(feed: feed)));
    await t.pump();
    expect(find.textContaining('Enciéndelo en el PC'), findsOneWidget);
    expect(feed.opened, isEmpty);
  });

  testWidgets('enseña la imagen, la confirma, cambia de monitor y se corta desde el PC', (t) async {
    final feed = _Feed();
    await t.pumpWidget(MaterialApp(home: ScreenView(feed: feed)));
    await t.pump();
    expect(feed.opened.single.$1, 2, reason: 'empieza por la principal');
    feed.send({'n': 1, 'img': _pixel});
    await t.pump();
    await t.pump();
    expect(find.byType(Image), findsOneWidget);
    expect(feed.acks, [1]);

    feed.send({'n': 2, 'locked': true});
    await t.pump();
    await t.pump();
    expect(find.textContaining('bloqueado'), findsOneWidget);
    expect(feed.acks, [1, 2]);

    await t.tap(find.byTooltip('Elegir pantalla'));
    await t.pump();
    await t.pump(const Duration(seconds: 1));
    await t.tap(find.textContaining('Pantalla 1'));
    await t.pump();
    await t.pump(const Duration(seconds: 1));
    expect(feed.opened.last.$1, 1);

    feed.send({'end': 'cortado'});
    await t.pump();
    await t.pump();
    expect(find.text('Cortado desde el PC.'), findsOneWidget);
    expect(find.text('Volver a intentar'), findsOneWidget);
  });

  testWidgets('al salir o guardar el móvil se deja de mirar', (t) async {
    final feed = _Feed();
    await t.pumpWidget(MaterialApp(home: ScreenView(feed: feed)));
    await t.pump();
    feed.send({'n': 1, 'img': _pixel});
    await t.pump();
    for (final s in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
      t.binding.handleAppLifecycleStateChanged(s);
    }
    await t.pump();
    expect(feed.left, isTrue);
    for (final s in [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
      t.binding.handleAppLifecycleStateChanged(s);
    }
    await t.pump();
    await t.pump();
    expect(feed.opened.length, 2);
    feed.left = false;
    await t.pumpWidget(const SizedBox());
    expect(feed.left, isTrue);
  });
}
