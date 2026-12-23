import 'package:excubia_movil/ui/chat_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final original = linkLauncher;
  tearDown(() => linkLauncher = original);

  Future<void> show(WidgetTester t, String text) => t.pumpWidget(MaterialApp(home: Scaffold(body: Md(text))));

  testWidgets('tocar el enlace de WhatsApp lo abre con el mensaje escrito', (t) async {
    final opened = <Uri>[];
    linkLauncher = (u) async {
      opened.add(u);
      return true;
    };
    await show(t, '[Abrir WhatsApp](https://wa.me/573001234567?text=Hola%20%28ma%C3%B1ana%29)');
    await t.tap(find.text('Abrir WhatsApp', findRichText: true));
    await t.pump();
    expect(opened.single.host, 'wa.me');
    expect(opened.single.queryParameters['text'], 'Hola (mañana)');
  });

  testWidgets('otros esquemas no se abren; un fallo se dice', (t) async {
    var calls = 0;
    linkLauncher = (_) async {
      calls++;
      return false;
    };
    await show(t, '[x](intent://algo)');
    await t.tap(find.text('x', findRichText: true));
    await t.pump();
    expect(calls, 0);
    await show(t, '[y](https://ejemplo.com)');
    await t.tap(find.text('y', findRichText: true));
    await t.pump();
    expect(calls, 1);
    expect(find.text('No se pudo abrir el enlace'), findsOneWidget);
  });
}
