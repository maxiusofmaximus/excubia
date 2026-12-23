/// La tarjeta de un correo: lo que se puede corregir antes de permitirlo (igual que en el escritorio).
class MailForm {
  const MailForm({required this.cuenta, required this.cuentas, required this.campos, required this.valores, required this.borrador});
  factory MailForm.fromJson(Map<String, dynamic> j) => MailForm(
        cuenta: '${j['cuenta'] ?? ''}',
        cuentas: [for (final c in (j['cuentas'] as List? ?? const [])) (id: '${c['id']}', nombre: '${c['nombre']}')],
        campos: [for (final c in (j['campos'] as List? ?? const [])) '$c'],
        valores: {for (final e in (j['valores'] as Map? ?? const {}).entries) '${e.key}': '${e.value ?? ''}'},
        borrador: j['borrador'] == true,
      );
  final String cuenta;
  final List<({String id, String nombre})> cuentas;
  final List<String> campos;
  final Map<String, String> valores;
  final bool borrador;

  /// Los valores de partida, con la cuenta y la hora como «2026-12-24T06:00».
  Map<String, String> start() => {'cuenta': cuenta, for (final k in campos) k: k == 'cuando' ? localTime(valores[k]) : (valores[k] ?? '')};

  /// Solo lo que cambió; nada si se permite tal cual.
  Map<String, String>? changes(Map<String, String> d) {
    final s = start();
    final out = {for (final k in s.keys) if ((d[k] ?? '') != s[k]) k: d[k] ?? ''};
    return out.isEmpty ? null : out;
  }

  /// Por qué no se puede enviar así, o nada.
  String? problem(Map<String, String> d, {DateTime? now}) {
    List<String> list(String k) => (d[k] ?? '').split(RegExp('[,;]')).map((x) => x.trim()).where((x) => x.isNotEmpty).toList();
    if (campos.contains('to') && list('to').isEmpty) return 'Falta a quién va.';
    for (final x in [...list('to'), ...list('cc'), ...list('bcc')]) {
      if (!RegExp(r'^[^@]*[^@\s]@[^@\s]+\.[^@\s]+$').hasMatch(x)) return '«$x» no es una dirección de correo.';
    }
    final at = DateTime.tryParse(d['cuando'] ?? '');
    if (at != null && !at.isAfter(now ?? DateTime.now())) return 'Esa hora ya pasó.';
    return null;
  }
}

String formatTime(DateTime d) {
  String p(int n) => '$n'.padLeft(2, '0');
  return '${d.year}-${p(d.month)}-${p(d.day)}T${p(d.hour)}:${p(d.minute)}';
}

String localTime(String? v) {
  if (v == null || v.isEmpty) return '';
  final d = DateTime.tryParse(v.length == 10 ? '${v}T09:00' : v);
  return d == null ? '' : formatTime(d.toLocal());
}

String scheduleHint(String cuenta) => cuenta == 'outlook'
    ? 'Lo envía Outlook a esa hora, aunque el PC esté apagado.'
    : 'Gmail no deja programar desde otras aplicaciones: lo envía Excubia, solo si el PC está encendido y Excubia abierta a esa hora.';
