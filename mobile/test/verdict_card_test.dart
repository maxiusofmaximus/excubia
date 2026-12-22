import 'package:excubia_movil/core/session.dart';
import 'package:excubia_movil/ui/verdict_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('la revisión enseña el sello, el problema y el botón, sin comandos bloqueados', (t) async {
    final v = VerdictEntry.from({
      'juez': 'ChatGPT', 'veredicto': 'mal', 'resumen': 'Falta el IVA.\n\n_(Al juez se le negó, por ser solo lectura: git log)_',
      'areas': {'correccion': 'mal', 'seguridad': 'bien'},
      'hallazgos': [{'nivel': 'grave', 'area': 'correccion', 'archivo': 'pago.ts:12', 'que': 'El total no suma el IVA', 'arreglo': 'Sumarlo'}],
    });
    expect(v.resumen, 'Falta el IVA.');
    await t.pumpWidget(MaterialApp(home: Scaffold(body: SingleChildScrollView(child: VerdictCard(verdict: v, onFix: () {})))));
    expect(find.text('Te necesita'), findsOneWidget);
    expect(find.text('pago.ts:12'), findsOneWidget);
    expect(find.byKey(const Key('arreglar')), findsOneWidget);
  });
}
