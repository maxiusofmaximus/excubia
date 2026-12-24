import 'dart:convert';

import 'package:excubia_movil/core/session.dart';
import 'package:excubia_movil/ui/photos.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

final _pixel = base64Decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==');

Photo _photo(String titulo, {bool referencia = true}) => Photo.of({'archivo': '$titulo.jpg', 'titulo': titulo, 'fuente': 'Wikimedia Commons', 'enlace': 'https://commons.wikimedia.org/x', 'referencia': referencia});

void main() {
  testWidgets('cada foto dice qué es y si es de referencia; al tocarla se ve grande', (t) async {
    await t.pumpWidget(MaterialApp(home: Scaffold(body: PhotoStrip([_photo('Cruze'), _photo('Mazda 3', referencia: false)], load: (_) async => _pixel))));
    await t.pumpAndSettle();
    expect(find.text('Cruze'), findsOneWidget);
    expect(find.text('De referencia, mismo modelo'), findsOneWidget);
    expect(find.text('Foto de la fuente'), findsOneWidget);
    expect(find.byType(Image), findsNWidgets(2));
    await t.tap(find.byType(Image).first);
    await t.pumpAndSettle();
    expect(find.text('Cerrar'), findsOneWidget);
  });

  testWidgets('si el PC no la da, se dice', (t) async {
    await t.pumpWidget(MaterialApp(home: Scaffold(body: PhotoStrip([_photo('Cruze')], load: (_) => Future.error('no')))));
    await t.pumpAndSettle();
    expect(find.text('No se pudo traer la foto'), findsOneWidget);
  });
}
