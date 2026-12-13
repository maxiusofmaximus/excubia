import 'package:excubia_movil/core/session.dart';
import 'package:flutter_test/flutter_test.dart';

Session run(List<Map<String, dynamic>> events) => events.fold(const Session(), reduce);

void main() {
  test('el hilo y el estado salen de los eventos', () {
    final s = run([
      {'type': 'user', 'text': 'hola', 'origin': 'movil'},
      {'type': 'text', 'text': 'Miro'},
      {'type': 'tool', 'name': 'Read', 'summary': 'README.md'},
    ]);
    expect(s.status, Status.working);
    expect(s.thread.length, 3);
    expect((s.thread.first as UserEntry).fromPhone, isTrue);
  });

  test('una tarjeta bloquea hasta que alguien la responde', () {
    var s = run([
      {'type': 'user', 'text': 'sube'},
      {'type': 'approval_request', 'id': 'a1', 'tool': 'Bash', 'summary': 'git push', 'reason': 'sube', 'canAlways': true},
    ]);
    expect(s.status, Status.blocked);
    expect(s.approvals.single.canAlways, isTrue);
    s = reduce(s, {'type': 'approval_answered', 'id': 'a1', 'origin': 'escritorio'});
    expect(s.approvals, isEmpty);
    expect(s.status, Status.working);
  });

  test('la tarjeta trae el porqué de Alfred y los bloqueos salen en el hilo', () {
    final s = run([
      {'type': 'approval_request', 'id': 'a2', 'tool': 'Bash', 'summary': 'supabase db push', 'reason': 'escribe en remoto', 'canAlways': true, 'context': 'Aplico las 71 migraciones.'},
      {'type': 'denied', 'tool': 'Read', 'summary': 'respaldo.sql.gz', 'reason': 'Regla de esta carpeta: nunca tocar *.sql.gz.'},
    ]);
    expect(s.approvals.single.context, 'Aplico las 71 migraciones.');
    expect((s.thread.last as ToolEntry).name, 'Bloqueado');
  });

  test('cambiar de proyecto empieza de cero y lo de otro proyecto no entra', () {
    var s = run([
      {'type': 'context', 'folder': 'D:\\a'},
      {'type': 'decision', 'id': 'd1', 'pregunta': '¿Sigo?', 'opciones': ['Sí']},
    ]);
    expect(s.decisions.single.opciones, ['Sí']);
    s = reduce(s, {'type': 'project', 'folder': 'D:\\b'});
    expect([s.thread.length, s.decisions.length], [0, 0]);
    s = reduce(s, {'type': 'text', 'text': 'de a', '_proyecto': 'D:\\a'});
    expect(s.thread, isEmpty);
    s = reduce(s, {'type': 'decision', 'id': 'd2', 'pregunta': 'x', '_proyecto': 'd:\\b\\'});
    s = reduce(s, {'type': 'decision_answered', 'id': 'd2'});
    expect(s.decisions, isEmpty);
  });

  test('un fallo del motor nunca parece un final normal', () {
    final s = run([
      {'type': 'user', 'text': 'x'},
      {'type': 'engine_error', 'error': {'kind': 'sin_cuota', 'titulo': 'Sin cuota', 'queHacer': 'Recarga'}},
      {'type': 'done'},
    ]);
    expect(s.status, Status.failed);
    expect(s.engineError?.kind, 'sin_cuota');
  });

  test('si la comprobación final falla, no está terminado', () {
    final s = run([
      {'type': 'user', 'text': 'x'},
      {'type': 'check', 'command': 'pnpm test', 'ok': false, 'output': '1 failed'},
      {'type': 'done'},
    ]);
    expect(s.status, Status.failed);
  });

  test('los eventos que no conoce no rompen nada', () {
    final s = run([{'type': 'grants', 'grants': []}, {'type': 'device_paired'}, {'type': 'ready'}]);
    expect(s.status, Status.idle);
  });

  test('responder a un aviso lo quita y la conversación termina bien', () {
    final s = run([
      {'type': 'user', 'text': 've a otro'},
      {'type': 'problem', 'que': 'No existe', 'porque': 'dime cuál'},
      {'type': 'done'},
      {'type': 'user', 'text': 'entonces créalo'},
      {'type': 'text', 'text': 'Hecho'},
      {'type': 'done'},
    ]);
    expect(s.problems, isEmpty);
    expect(s.status, Status.done);
  });

  test('la carpeta y las concedidas llegan del PC', () {
    final s = run([
      {'type': 'grants', 'grants': [{'folder': 'D:\\a', 'rules': []}, {'folder': 'D:\\b', 'rules': []}]},
      {'type': 'user', 'text': 'hola', 'folder': 'D:\\a'},
    ]);
    expect(s.grants, ['D:\\a', 'D:\\b']);
    expect(s.folder, 'D:\\a');
  });
}
