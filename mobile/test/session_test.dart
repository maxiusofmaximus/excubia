import 'package:excubia_movil/core/session.dart';
import 'package:excubia_movil/ui/waiting.dart';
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

  test('un recordatorio aparece como mensaje de Alfred sin cambiar el estado', () {
    final s = run([
      {'type': 'done'},
      {'type': 'reminder', 'texto': 'Enviar la bitácora 10', 'mensaje': '⏰ **Recordatorio:** Enviar la bitácora 10'},
    ]);
    expect((s.thread.last as AgentEntry).text, '⏰ **Recordatorio:** Enviar la bitácora 10');
    expect(s.status, run([{'type': 'done'}]).status);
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

  test('las decisiones llegan y se van al responderlas', () {
    var s = run([
      {'type': 'decision', 'id': 'd1', 'pregunta': '¿Sigo?', 'opciones': ['Sí']},
    ]);
    expect(s.decisions.single.opciones, ['Sí']);
    s = reduce(s, {'type': 'decision_answered', 'id': 'd1'});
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

  test('el aviso del vigía no deja la conversación bloqueada al terminar', () {
    final s = run([
      {'type': 'user', 'text': 'x'},
      {'type': 'problem', 'que': 'Alfred lleva 8 minutos sin dar señales', 'porque': '…', 'stall': true},
      {'type': 'done'},
    ]);
    expect(s.status, Status.done);
    expect(s.problems, isEmpty);
  });

  test('si el programa de las pruebas no está instalado, no cuenta como fallo', () {
    final s = run([
      {'type': 'user', 'text': 'x'},
      {'type': 'check', 'command': 'node --test', 'ok': false, 'output': '', 'missing': 'node'},
      {'type': 'done'},
    ]);
    expect(s.status, Status.done);
    expect(s.check?.missing, 'node');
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

  test('la recomendada viaja con la decisión y las respuestas guardadas se cuentan hasta salir', () {
    var s = const Session();
    s = reduce(s, {'type': 'decision', 'id': 'd1', 'pregunta': '¿Correo?', 'opciones': ['Brevo', 'Otro'], 'recomendada': 'Brevo', 'porque': 'ya está pagado'});
    expect(s.decisions.single.recomendada, 'Brevo');
    expect(s.decisions.single.porque, 'ya está pagado');
    s = reduce(s, {'type': 'decision', 'id': 'd2', 'pregunta': '¿IA?', 'opciones': []});
    s = reduce(s, {'type': 'decision', 'id': 'd3', 'pregunta': '¿Storage?', 'opciones': []});
    s = reduce(s, {'type': 'decision_answered', 'id': 'd1', 'respuesta': 'Brevo'});
    s = reduce(s, {'type': 'decision_answered', 'id': 'd2', 'descartada': true});
    expect(s.ready, 1);
    s = reduce(s, {'type': 'user', 'text': 'Mi decisión: …'});
    expect(s.ready, 0);
  });

  test('el juez: revisando, veredicto en el hilo, y la cola se vacía al llegarle', () {
    var s = run([
      {'type': 'user', 'text': 'haz la tienda'},
      {'type': 'queued', 'text': 'y un carrito'},
      {'type': 'done'},
      {'type': 'verdict_pending', 'juez': 'ChatGPT'},
    ]);
    expect(s.judging, 'ChatGPT');
    expect(s.queued, ['y un carrito']);
    s = reduce(s, {'type': 'verdict', 'juez': 'ChatGPT', 'veredicto': 'revisar', 'resumen': 'Falta el carrito'});
    expect(s.judging, isNull);
    expect((s.thread.last as VerdictEntry).veredicto, 'revisar');
    s = reduce(s, {'type': 'user', 'text': 'y un carrito'});
    expect(s.queued, isEmpty);
  });

  test('lo que entra en cola mientras arranca el turno sigue esperando', () {
    final s = run([
      {'type': 'queued', 'text': 'a'},
      {'type': 'queued', 'text': 'b'},
      {'type': 'user', 'text': 'a', 'carried': 1},
    ]);
    expect(s.queued, ['b']);
  });

  test('la copia separada se ve hasta que se traen los cambios', () {
    var s = run([{'type': 'user', 'text': 'carrito'}, {'type': 'worktree', 'branch': 'excubia/carrito-1'}]);
    expect(s.copyBranch, 'excubia/carrito-1');
    s = reduce(s, {'type': 'worktree_done', 'merged': true});
    expect(s.copyBranch, isNull);
  });

  test('memoria de la conversación y resumen del motor', () {
    var s = reduce(const Session(), {'type': 'done', 'contextPct': 84});
    expect(s.contextPct, 84);
    s = reduce(s, {'type': 'compacted'});
    expect(s.contextPct, isNull);
    expect((s.thread.last as ToolEntry).name, 'Resumen');
  });

  test('mientras Alfred no contesta: arrancando y después pensando (como en el PC)', () {
    expect(run([{'type': 'user', 'text': 'x'}]).started, isFalse);
    expect(run([{'type': 'user', 'text': 'x'}, {'type': 'session', 'sessionId': 's'}]).started, isTrue);
    expect(waitingSteps(false, 30).map((s) => s.state), [StepState.done, StepState.active, StepState.pending]);
    expect(waitingSteps(true, 30).map((s) => s.state), [StepState.done, StepState.done, StepState.active]);
    expect(waitingSteps(true, 120)[2].note, contains('Alfred sigue esperando'));
  });


  test('corte pasajero: Alfred espera la cuota y sigue solo, sin darlo por fallo', () {
    var s = reduce(const Session(), {'type': 'user', 'text': 'x'});
    s = reduce(s, {'type': 'waiting_quota', 'porque': 'El motor llegó a su límite de uso', 'hasta': DateTime(2026, 12, 16, 16, 5).millisecondsSinceEpoch, 'intento': 1});
    expect(s.status, Status.working);
    expect(s.engineError, isNull);
    final t = quotaWaitText(s.waiting!, DateTime(2026, 12, 16, 14));
    expect(t.title, 'El motor llegó a su límite de uso: Alfred espera y seguirá solo');
    expect(t.when, 'Vuelve a intentarlo a las 16:05 (faltan 2 h 5 min).');
    expect(quotaWaitText(s.waiting!, DateTime(2026, 12, 16, 16, 3, 30)).when, contains('faltan 2 min'));
    expect(quotaWaitText(s.waiting!, DateTime(2026, 12, 16, 16, 4, 30)).when, contains('menos de un minuto'));
    s = reduce(s, {'type': 'text', 'text': 'sigo'});
    expect(s.waiting, isNull);
  });

  test('toolLabel pone en palabras las herramientas de las integraciones', () {
    expect(toolLabel('mcp__gmail_excubia__create_draft'), 'Gmail · create draft');
    expect(toolLabel('mcp__claude_ai_Google_Calendar__list_events'), 'Google Calendar · list events');
    expect(toolLabel('Bash'), 'Bash');
  });
}
