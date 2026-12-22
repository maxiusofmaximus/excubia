/// Avisos del celular: lo mismo que avisa el PC (`app/src-tauri/src/notify.rs`), para que ambos digan
/// lo mismo. Solo lo que necesita a la persona o lo que acaba; nunca el progreso. Tardar no es
/// estar parado: el aviso tranquilo del vigía no se notifica, y esperar la cuota se dice una vez.
class Alert {
  const Alert(this.conversationId, this.head, this.body);
  final String conversationId;
  final String head;
  final String body;

  @override
  bool operator ==(Object other) => other is Alert && other.conversationId == conversationId && other.head == head && other.body == body;
  @override
  int get hashCode => Object.hash(conversationId, head, body);
  @override
  String toString() => 'Alert($conversationId, $head, $body)';
}

class Alerts {
  /// Decisiones sin contestar por conversación (las que Alfred deja al terminar).
  final Map<String, Set<String>> _decisions = {};

  /// Conversaciones cuyo turno ya avisó de un fallo: su «done» no se avisa otra vez.
  final Set<String> _failed = {};

  Alert? notice(Map<String, dynamic> e) {
    final cid = e['conversationId'];
    if (cid is! String) return null;
    String text(String k) => e[k] is String ? e[k] as String : '';
    Alert alert(String head, String body) => Alert(cid, head, line(body));
    switch (e['type']) {
      case 'user':
        _failed.remove(cid);
        return null;
      case 'decision':
        (_decisions[cid] ??= {}).add(text('id'));
        return null;
      case 'decision_answered':
        _decisions[cid]?.remove(text('id'));
        return null;
      case 'approval_request':
        return alert('Alfred pide permiso', text('summary'));
      case 'reminder':
        return alert('Recordatorio', text('texto'));
      case 'problem':
        return e['stall'] == true ? null : alert('A Alfred le falta algo', text('que'));
      case 'waiting_quota':
        return e['intento'] == 1 ? alert('Alfred espera y seguirá solo', '${text('porque')}. Retoma el trabajo en cuanto vuelva.') : null;
      case 'engine_error':
        _failed.add(cid);
        final err = e['error'];
        final titulo = err is Map && err['titulo'] is String ? err['titulo'] as String : 'Algo falló';
        return alert('Alfred se detuvo', titulo);
      case 'done':
        if (_failed.remove(cid)) return null;
        final left = _decisions[cid]?.length ?? 0;
        final result = text('result');
        final body = switch (left) {
          0 => result.trim().isEmpty ? 'Listo.' : result,
          1 => 'Te deja 1 decisión.',
          _ => 'Te deja $left decisiones.',
        };
        return alert('Alfred terminó', body);
      case 'verdict':
        return text('veredicto') != 'bien' && e['error'] != true && e['arregla'] != true ? alert('El juez pide revisar', text('resumen')) : null;
    }
    return null;
  }
}

/// La primera línea con texto, sin marcas de Markdown y como mucho 140 caracteres.
String line(String text) {
  final first = text.split('\n').map((l) => l.trim()).firstWhere((l) => l.isNotEmpty, orElse: () => '');
  final clean = first.replaceFirst(RegExp(r'^[#\-*> ]+'), '').replaceAll('**', '').replaceAll('`', '');
  final chars = clean.runes.toList();
  return chars.length > 140 ? '${String.fromCharCodes(chars.take(139)).trimRight()}…' : clean;
}
