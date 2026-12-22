import 'package:excubia_movil/core/alerts.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  Alert? ev(Alerts a, Map<String, dynamic> e) => a.notice({'conversationId': 'c1', ...e});

  test('solo lo que necesita a la persona o lo que acaba (igual que el PC)', () {
    final a = Alerts();
    expect(ev(a, {'type': 'text', 'text': 'miro'}), isNull, reason: 'el progreso no se avisa');
    expect(ev(a, {'type': 'tool', 'name': 'Read'}), isNull);
    expect(ev(a, {'type': 'approval_request', 'id': 'a', 'summary': 'git push origin main'}), const Alert('c1', 'Alfred pide permiso', 'git push origin main'));
    expect(ev(a, {'type': 'done', 'result': '## Hecho\n\n**Listo**: tienda creada'}), const Alert('c1', 'Alfred terminó', 'Hecho'));
    expect(a.notice({'type': 'done'}), isNull, reason: 'sin conversación no hay aviso');
  });

  test('un recordatorio se avisa en el celular', () {
    expect(ev(Alerts(), {'type': 'reminder', 'texto': 'Enviar la bitácora 10', 'mensaje': '⏰ …'}), const Alert('c1', 'Recordatorio', 'Enviar la bitácora 10'));
  });

  test('al terminar cuenta las decisiones que quedan', () {
    final a = Alerts();
    ev(a, {'type': 'decision', 'id': 'd1'});
    ev(a, {'type': 'decision', 'id': 'd2'});
    expect(ev(a, {'type': 'done'})!.body, 'Te deja 2 decisiones.');
    ev(a, {'type': 'decision_answered', 'id': 'd1'});
    expect(ev(a, {'type': 'done'})!.body, 'Te deja 1 decisión.');
  });

  test('un fallo se avisa una vez; tardar o esperar la cuota no es detenerse', () {
    final a = Alerts();
    expect(ev(a, {'type': 'engine_error', 'error': {'titulo': 'Sin sesión'}}), const Alert('c1', 'Alfred se detuvo', 'Sin sesión'));
    expect(ev(a, {'type': 'done'}), isNull);
    expect(ev(a, {'type': 'problem', 'que': 'El proveedor está tardando', 'stall': true}), isNull);
    expect(ev(a, {'type': 'waiting_quota', 'porque': 'El motor llegó a su límite de uso', 'intento': 1})!.head, 'Alfred espera y seguirá solo');
    expect(ev(a, {'type': 'waiting_quota', 'porque': 'x', 'intento': 2}), isNull);
    expect(ev(a, {'type': 'verdict', 'veredicto': 'revisar', 'resumen': 'Falta probar el carrito'})!.body, 'Falta probar el carrito');
    expect(ev(a, {'type': 'verdict', 'veredicto': 'bien', 'resumen': 'ok'}), isNull);
    expect(ev(a, {'type': 'verdict', 'veredicto': 'mal', 'resumen': 'x', 'arregla': true}), isNull, reason: 'Alfred ya lo corrige');
  });

  test('línea corta', () {
    expect(line('a' * 200).runes.length, 140);
    expect(line('\n\n- `npm test` pasa'), 'npm test pasa');
  });
}
