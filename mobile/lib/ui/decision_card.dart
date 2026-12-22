import 'package:flutter/material.dart';

import '../core/session.dart';
import 'theme.dart';

/// Lo que se le manda a Alfred cuando una decisión llega sin recomendación (igual que en el PC).
const askRecommendation = 'No me dijiste cuál recomiendas. Dime cuál de esas opciones recomiendas y por qué, en una frase, y vuelve a escribir la DECISIÓN con (recomendada) y PORQUE.';

/// Una decisión pendiente: opciones o respuesta libre, «Después» y «Descartar». La usan la conversación y
/// la cola «Te necesita» del inicio. Los callbacks devuelven un error para mostrar, o null.
class DecisionCard extends StatefulWidget {
  const DecisionCard({super.key, required this.decision, this.warning, required this.total, required this.onAnswer, required this.onDismiss, required this.onLater, required this.onError, this.where, this.onOpen});
  final Decision decision;

  /// Reparo del juez que conviene ver antes de contestar.
  final String? warning;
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
                  child: Row(children: [
                    Flexible(child: Text(widget.where!, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12, color: Noche.muted, decoration: TextDecoration.underline, decorationColor: Noche.muted))),
                    const Text('  ›', style: TextStyle(fontSize: 12, color: Noche.muted)),
                  ]),
                ),
              ),
            if (widget.warning != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Text(widget.warning!, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: Noche.accent)),
              ),
            Text(d.pregunta, style: const TextStyle(fontWeight: FontWeight.w700)),
            const SizedBox(height: 10),
            Wrap(spacing: 8, runSpacing: 8, children: [
              // La que recomienda Alfred va primera y destacada.
              for (final o in [...d.opciones.where((o) => o == d.recomendada), ...d.opciones.where((o) => o != d.recomendada)])
                if (o == d.recomendada)
                  FilledButton(key: const Key('recomendada'), onPressed: _sending ? null : () => _run(() => widget.onAnswer(o)), child: Text('★ $o', softWrap: true))
                else
                  OutlinedButton(onPressed: _sending ? null : () => _run(() => widget.onAnswer(o)), child: Text(o, softWrap: true)),
            ]),
            if (d.opciones.length > 1 && d.recomendada == null)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Wrap(crossAxisAlignment: WrapCrossAlignment.center, spacing: 6, children: [
                  const Text('Alfred no dijo cuál recomienda.', style: TextStyle(fontSize: 12, color: Noche.muted)),
                  TextButton(
                    key: const Key('pedir-recomendacion'),
                    onPressed: _sending ? null : () => _run(() => widget.onAnswer(askRecommendation)),
                    child: const Text('Pídele su recomendación', style: TextStyle(fontSize: 12)),
                  ),
                ]),
              ),
            if (d.porque != null)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text('Alfred recomienda${d.recomendada != null ? ' «${d.recomendada}»' : ''}: ${d.porque}', style: const TextStyle(fontSize: 12, color: Noche.muted)),
              ),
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

/// Respuestas guardadas que Alfred aún no recibió: le llegan juntas al contestar la última, o ya con el botón.
class SavedAnswers extends StatelessWidget {
  const SavedAnswers({super.key, required this.count, required this.left, required this.working, required this.onSend});
  final int count;
  final int left;
  final bool working;
  final VoidCallback onSend;

  @override
  Widget build(BuildContext context) {
    if (count == 0) return const SizedBox.shrink();
    final what = count == 1 ? '1 respuesta guardada' : '$count respuestas guardadas';
    final when = working ? 'Alfred las recibe al terminar lo que está haciendo' : left == 1 ? 'Alfred las recibe juntas cuando contestes la que queda' : left > 0 ? 'Alfred las recibe juntas cuando contestes las $left que quedan' : 'Saliendo hacia Alfred…';
    return Container(
      key: const Key('respuestas-guardadas'),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: const BoxDecoration(color: Noche.surface, border: Border(left: BorderSide(color: Noche.accent, width: 4))),
      child: Row(children: [
        Expanded(child: Text('$what · $when', style: const TextStyle(fontSize: 13))),
        if (!working && left > 0) TextButton(key: const Key('enviar-ya'), onPressed: onSend, child: const Text('Enviar ya')),
      ]),
    );
  }
}
