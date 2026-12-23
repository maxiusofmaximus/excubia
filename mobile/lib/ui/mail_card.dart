import 'package:flutter/material.dart';

import '../core/mail.dart';
import '../core/session.dart';
import 'theme.dart';

typedef MailAnswer = Future<void> Function({required bool allow, bool always, Map<String, String>? edit});

/// Permiso de un correo: se ve entero y se puede corregir (cuenta, destinatarios, asunto, texto y hora) antes de enviarlo.
class MailCard extends StatefulWidget {
  const MailCard({super.key, required this.approval, required this.mail, required this.onAnswer});
  final Approval approval;
  final MailForm mail;
  final MailAnswer onAnswer;

  @override
  State<MailCard> createState() => _MailCardState();
}

class _MailCardState extends State<MailCard> {
  static const _labels = {'to': 'Para', 'cc': 'CC', 'bcc': 'CCO', 'subject': 'Asunto', 'body': 'Texto'};
  late final Map<String, String> _d = widget.mail.start();
  late final Map<String, TextEditingController> _text = {for (final k in widget.mail.campos) if (_labels.containsKey(k)) k: TextEditingController(text: _d[k])};
  bool _editing = false;
  bool _busy = false;

  @override
  void dispose() {
    for (final t in _text.values) {
      t.dispose();
    }
    super.dispose();
  }

  Future<void> _answer(bool allow, {bool always = false}) async {
    setState(() => _busy = true);
    await widget.onAnswer(allow: allow, always: always, edit: allow ? widget.mail.changes(_d) : null);
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _pickTime() async {
    final now = DateTime.now();
    final from = DateTime.tryParse(_d['cuando'] ?? '') ?? now.add(const Duration(hours: 1));
    final day = await showDatePicker(context: context, initialDate: from.isBefore(now) ? now : from, firstDate: DateTime(now.year, now.month, now.day), lastDate: now.add(const Duration(days: 365)));
    if (day == null || !mounted) return;
    final hour = await showTimePicker(context: context, initialTime: TimeOfDay.fromDateTime(from));
    if (hour == null || !mounted) return;
    setState(() => _d['cuando'] = formatTime(DateTime(day.year, day.month, day.day, hour.hour, hour.minute)));
  }

  @override
  Widget build(BuildContext context) {
    final a = widget.approval, m = widget.mail;
    final problem = m.problem(_d);
    final when = _d['cuando'] ?? '';
    final notes = a.reason.split('\n').skip(1).join('\n');
    final attachments = RegExp(r'^Adjuntos: (.+)$', multiLine: true).firstMatch(a.summary)?.group(1);
    return Container(
      margin: const EdgeInsets.only(top: 16),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: Noche.surface, border: Border.all(color: Noche.text, width: 2), boxShadow: const [BoxShadow(color: Noche.hard, offset: Offset(5, 5))]),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text(m.borrador ? '¿GUARDO ESTE BORRADOR?' : '¿ENVÍO ESTE CORREO?', style: const TextStyle(fontWeight: FontWeight.w900)),
        if (notes.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text(notes)),
        const SizedBox(height: 8),
        if (m.cuentas.length > 1)
          DropdownButtonFormField<String>(
            key: Key('cuenta-${a.id}'),
            initialValue: _d['cuenta'],
            isExpanded: true,
            decoration: const InputDecoration(labelText: 'De'),
            items: [for (final c in m.cuentas) DropdownMenuItem(value: c.id, child: Text(c.nombre, overflow: TextOverflow.ellipsis))],
            onChanged: (v) => setState(() => _d['cuenta'] = v ?? m.cuenta),
          )
        else if (m.cuentas.isNotEmpty)
          Text('De: ${m.cuentas.first.nombre}'),
        for (final k in _text.keys)
          if (_editing)
            TextField(key: Key('$k-${a.id}'), controller: _text[k], minLines: 1, maxLines: k == 'body' ? 10 : 2, decoration: InputDecoration(labelText: _labels[k]), onChanged: (v) => setState(() => _d[k] = v))
          else if ((_d[k] ?? '').isNotEmpty)
            Padding(padding: const EdgeInsets.only(top: 6), child: Text(k == 'body' ? _d[k]! : '${_labels[k]}: ${_d[k]}')),
        if (attachments != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text('Adjuntos: $attachments', style: const TextStyle(color: Noche.muted, fontSize: 13))),
        if (m.campos.contains('cuando')) ...[
          const SizedBox(height: 8),
          Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
            Text(when.isEmpty ? 'Se envía ahora' : 'Se envía el ${when.replaceFirst('T', ' a las ')} (hora del PC)'),
            TextButton(onPressed: _pickTime, child: Text(when.isEmpty ? 'Programar' : 'Cambiar hora')),
            if (when.isNotEmpty) TextButton(onPressed: () => setState(() => _d['cuando'] = ''), child: const Text('Enviar ahora')),
          ]),
          if (when.isNotEmpty) Text(scheduleHint(_d['cuenta'] ?? ''), style: const TextStyle(color: Noche.muted, fontSize: 13)),
        ],
        if (problem != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(problem, style: const TextStyle(fontWeight: FontWeight.w700))),
        const SizedBox(height: 10),
        Wrap(spacing: 8, runSpacing: 6, children: [
          FilledButton(key: Key('permitir-${a.id}'), onPressed: _busy || problem != null ? null : () => _answer(true), child: Text(m.borrador ? 'Guardar borrador' : when.isEmpty ? 'Enviar' : 'Programar')),
          if (a.canAlways) OutlinedButton(onPressed: _busy || problem != null ? null : () => _answer(true, always: true), child: const Text('Siempre en este proyecto')),
          OutlinedButton(key: Key('editar-${a.id}'), onPressed: () => setState(() => _editing = !_editing), child: Text(_editing ? 'Ver' : 'Editar')),
          TextButton(onPressed: _busy ? null : () => _answer(false), child: const Text('Rechazar')),
        ]),
      ]),
    );
  }
}
