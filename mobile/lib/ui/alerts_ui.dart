import 'package:flutter/material.dart';

import '../core/watch.dart';
import 'theme.dart';

const _why = 'El celular te avisa cuando Alfred termina, pide permiso o te necesita, aunque cierres la app. '
    'No pasa por Google: habla directo con tu PC. Android mostrará un aviso fijo, «Excubia está atento a tu PC».';

/// Se ofrece una vez, explicando qué hace y qué se verá, en vez de activarlo por sorpresa.
class AlertsOffer extends StatelessWidget {
  const AlertsOffer({super.key});

  @override
  Widget build(BuildContext context) => ValueListenableBuilder<bool?>(
        valueListenable: alertsChoice,
        builder: (context, choice, _) => choice != null
            ? const SizedBox.shrink()
            : Container(
                key: const Key('ofrecer-avisos'),
                margin: const EdgeInsets.only(top: 12),
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(color: Noche.surface, border: Border.all(color: Noche.line)),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  const Text('¿Te aviso en este celular?', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
                  const SizedBox(height: 6),
                  const Text(_why, style: TextStyle(color: Noche.muted)),
                  const SizedBox(height: 10),
                  Row(children: [
                    FilledButton(
                      key: const Key('activar-avisos'),
                      style: FilledButton.styleFrom(backgroundColor: Noche.accent, foregroundColor: Noche.onAccent),
                      onPressed: () => _set(context, true),
                      child: const Text('Activar avisos'),
                    ),
                    const SizedBox(width: 8),
                    TextButton(onPressed: () => _set(context, false), child: const Text('Ahora no')),
                  ]),
                ]),
              ),
      );
}

Future<void> _set(BuildContext context, bool on) async {
  final err = await setAlerts(on);
  if (err != null && context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(err)));
}

/// Desde el menú: ver y cambiar los avisos cuando quieras.
Future<void> showAlertsSheet(BuildContext context) => showModalBottomSheet<void>(
      context: context,
      backgroundColor: Noche.surface,
      builder: (context) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
          child: ValueListenableBuilder<bool?>(
            valueListenable: alertsChoice,
            builder: (context, choice, _) => Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              const Text('Avisos en este celular', style: TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
              const SizedBox(height: 6),
              const Text(_why, style: TextStyle(color: Noche.muted)),
              SwitchListTile(
                key: const Key('interruptor-avisos'),
                contentPadding: EdgeInsets.zero,
                value: choice == true,
                activeThumbColor: Noche.accent,
                title: const Text('Avisarme aquí'),
                onChanged: (on) => _set(context, on),
              ),
            ]),
          ),
        ),
      ),
    );
