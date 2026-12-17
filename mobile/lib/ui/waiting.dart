import 'dart:async';

import 'package:flutter/material.dart';

import '../core/session.dart' show QuotaWait;
import 'theme.dart';

enum StepState { done, active, pending }

class WaitingStep {
  const WaitingStep(this.label, this.state, [this.note]);
  final String label;
  final StepState state;
  final String? note;
}

/// Los pasos mientras Alfred no ha contestado todavía (los mismos que en el PC).
List<WaitingStep> waitingSteps(bool started, int seconds) => [
      const WaitingStep('Mensaje recibido', StepState.done),
      started
          ? const WaitingStep('Motor listo', StepState.done)
          : WaitingStep('Arrancando el motor', StepState.active, seconds >= 8 ? 'La primera vez puede tardar un par de minutos.' : null),
      WaitingStep(
        'Alfred está pensando',
        started ? StepState.active : StepState.pending,
        // Tardar no es estar parado: hay proveedores que tardan media hora o más. Se tranquiliza, no se alarma.
        started && seconds >= 90 ? 'Algunos modelos tardan varios minutos (o mucho más) en contestar. Alfred sigue esperando; no hace falta hacer nada.' : null,
      ),
    ];

String _clock(int s) => '${s ~/ 60}:${(s % 60).toString().padLeft(2, '0')}';

/// Lo que se dice mientras Alfred espera la cuota: a qué hora sigue y cuánto falta (igual que en el PC).
({String title, String when}) quotaWaitText(QuotaWait w, DateTime now) {
  final left = w.hasta.difference(now).inSeconds.clamp(0, 1 << 31);
  final h = left ~/ 3600;
  final rest = h > 0 ? '$h h ${(left % 3600) ~/ 60} min' : left < 60 ? 'menos de un minuto' : '${(left + 59) ~/ 60} min';
  final at = '${w.hasta.hour.toString().padLeft(2, '0')}:${w.hasta.minute.toString().padLeft(2, '0')}';
  return (title: '${w.porque}: Alfred espera y seguirá solo', when: 'Vuelve a intentarlo a las $at (faltan $rest).');
}

/// Mientras Alfred no ha dicho nada todavía: qué está pasando, paso a paso, y cuánto lleva.
class Waiting extends StatefulWidget {
  const Waiting({super.key, required this.started, this.wait});
  final bool started;

  /// Corte pasajero: en vez de los pasos, a qué hora sigue solo.
  final QuotaWait? wait;

  @override
  State<Waiting> createState() => _WaitingState();
}

class _WaitingState extends State<Waiting> with SingleTickerProviderStateMixin {
  int _seconds = 0;
  Timer? _timer;
  late final AnimationController _pulse = AnimationController(vsync: this, duration: const Duration(milliseconds: 1400));

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(const Duration(seconds: 1), (_) => setState(() => _seconds++));
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // Con «quitar animaciones» del sistema, el punto activo queda quieto.
    if (MediaQuery.of(context).disableAnimations) {
      _pulse.stop();
    } else if (!_pulse.isAnimating) {
      _pulse.repeat();
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    _pulse.dispose();
    super.dispose();
  }

  Widget _dot(StepState state) {
    switch (state) {
      case StepState.done:
        return Container(
          width: 16,
          height: 16,
          decoration: const BoxDecoration(color: Noche.accent, shape: BoxShape.circle),
          child: const Icon(Icons.check, size: 12, color: Noche.onAccent),
        );
      case StepState.pending:
        return Container(
          width: 16,
          height: 16,
          decoration: BoxDecoration(shape: BoxShape.circle, border: Border.all(color: Noche.muted.withValues(alpha: 0.5))),
        );
      case StepState.active:
        return SizedBox(
          width: 16,
          height: 16,
          child: AnimatedBuilder(
            animation: _pulse,
            builder: (_, _) => Stack(alignment: Alignment.center, children: [
              Transform.scale(
                scale: 1 + _pulse.value * 0.8,
                child: Container(
                  decoration: BoxDecoration(color: Noche.accent.withValues(alpha: 0.4 * (1 - _pulse.value)), shape: BoxShape.circle),
                ),
              ),
              Container(width: 10, height: 10, decoration: const BoxDecoration(color: Noche.accent, shape: BoxShape.circle)),
            ]),
          ),
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    final w = widget.wait;
    final q = w == null ? null : quotaWaitText(w, DateTime.now());
    final steps = q == null ? waitingSteps(widget.started, _seconds) : [WaitingStep(q.title, StepState.active, '${q.when} No hace falta hacer nada; si prefieres no esperar, pulsa Parar (■).')];
    return Container(
      key: const Key('espera'),
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(color: Noche.surface, border: Border.all(color: Noche.line)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        for (final s in steps)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 4),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Padding(padding: const EdgeInsets.only(top: 2), child: _dot(s.state)),
              const SizedBox(width: 10),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text.rich(TextSpan(children: [
                    TextSpan(
                      text: s.label,
                      style: TextStyle(
                        color: s.state == StepState.pending ? Noche.muted : Noche.text,
                        fontWeight: s.state == StepState.active ? FontWeight.w600 : FontWeight.normal,
                      ),
                    ),
                    if (s.state == StepState.active && q == null)
                      TextSpan(text: '  ${_clock(_seconds)}', style: const TextStyle(fontSize: 12, color: Noche.muted, fontFamily: 'monospace')),
                  ])),
                  if (s.note != null) Text(s.note!, style: const TextStyle(fontSize: 12, color: Noche.muted)),
                ]),
              ),
            ]),
          ),
      ]),
    );
  }
}
