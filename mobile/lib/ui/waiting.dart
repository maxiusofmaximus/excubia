import 'dart:async';

import 'package:flutter/material.dart';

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
        started && seconds >= 90 ? 'El modelo está tardando en contestar. Si se alarga, pulsa Parar (■) y prueba con otro modelo.' : null,
      ),
    ];

String _clock(int s) => '${s ~/ 60}:${(s % 60).toString().padLeft(2, '0')}';

/// Mientras Alfred no ha dicho nada todavía: qué está pasando, paso a paso, y cuánto lleva.
class Waiting extends StatefulWidget {
  const Waiting({super.key, required this.started});
  final bool started;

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
    final steps = waitingSteps(widget.started, _seconds);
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
                    if (s.state == StepState.active)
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
