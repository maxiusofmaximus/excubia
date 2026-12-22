import 'package:excubia_movil/core/session.dart';
import 'package:excubia_movil/ui/verdict_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('mientras el juez revisa o queda algo grave, la persona lo sabe', () {
    var s = reduce(const Session(), {'type': 'user', 'text': 'x', 'origin': 'pc'});
    s = reduce(s, {'type': 'done'});
    s = reduce(s, {'type': 'verdict_pending', 'juez': 'ChatGPT'});
    expect(reviewWarning(s), contains('revisando'));
    final fixing = reduce(s, {'type': 'verdict', 'juez': 'ChatGPT', 'veredicto': 'mal', 'resumen': 'r', 'arregla': true});
    expect(needsReview(fixing), isFalse);
    final bad = reduce(s, {'type': 'verdict', 'juez': 'ChatGPT', 'veredicto': 'mal', 'resumen': 'r'});
    expect(needsReview(bad), isTrue);
    expect(reviewWarning(bad), contains('grave'));
  });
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
