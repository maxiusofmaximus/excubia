import 'package:flutter/material.dart';

import '../core/session.dart';
import 'theme.dart';

/// Una decisión pendiente: opciones o respuesta libre, «Después» y «Descartar». La usan la conversación y
/// la cola «Te necesita» del inicio. Los callbacks devuelven un error para mostrar, o null.
class DecisionCard extends StatefulWidget {
  const DecisionCard({super.key, required this.decision, required this.total, required this.onAnswer, required this.onDismiss, required this.onLater, required this.onError, this.where, this.onOpen});
  final Decision decision;
  final int total;
  final Future<String?> Function(String text) onAnswer;
  final Future<String?> Function() onDismiss;
  final VoidCallback onLater;
  final void Function(String message) onError;

  /// De dónde viene (proyecto · conversación), en la cola del inicio.
  final String? where;
  final VoidCallback? onOpen;

  @override
  State<DecisionCard> createState() => _DecisionCardState();
}

class _DecisionCardState extends State<DecisionCard> {
  final _text = TextEditingController();
  bool _sending = false;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  Future<void> _run(Future<String?> Function() action) async {
    if (_sending) return;
    FocusScope.of(context).unfocus();
    setState(() => _sending = true);
    final err = await action();
    if (!mounted) return;
    setState(() => _sending = false);
    if (err != null) widget.onError(err);
  }

  @override
  Widget build(BuildContext context) {
    final d = widget.decision;
    return Container(
      key: Key('decision-${d.id}'),
      decoration: BoxDecoration(color: Noche.surface, border: Border.all(color: Noche.text, width: 2)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
          decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: Noche.text, width: 2))),
          child: Row(children: [
            const Expanded(child: Text('TU DECISIÓN', style: TextStyle(fontWeight: FontWeight.w900))),
            if (widget.total > 1) Text('1 de ${widget.total}', key: const Key('decision-cuenta'), style: const TextStyle(fontFamily: 'monospace', fontSize: 12, color: Noche.muted)),
          ]),
        ),
        Padding(
          padding: const EdgeInsets.all(14),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (widget.where != null)
              InkWell(
                onTap: widget.onOpen,
                child: Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: Text('${widget.where!}  ›', style: const TextStyle(fontSize: 12, color: Noche.muted, decoration: TextDecoration.underline)),
                ),
              ),
            Text(d.pregunta, style: const TextStyle(fontWeight: FontWeight.w700)),
            const SizedBox(height: 10),
            Wrap(spacing: 8, runSpacing: 8, children: [
              for (final o in d.opciones) OutlinedButton(onPressed: _sending ? null : () => _run(() => widget.onAnswer(o)), child: Text(o)),
            ]),
            TextField(
              controller: _text,
              decoration: InputDecoration(hintText: d.opciones.isEmpty ? 'Tu respuesta' : '…o responde con tus palabras'),
              onSubmitted: (v) => v.trim().isEmpty ? null : _run(() => widget.onAnswer(v.trim())),
            ),
            Row(children: [
              if (widget.total > 1) TextButton(onPressed: widget.onLater, child: const Text('Después')),
              TextButton(key: const Key('descartar'), onPressed: _sending ? null : () => _run(widget.onDismiss), child: const Text('Descartar')),
            ]),
          ]),
        ),
      ]),
    );
  }
}
