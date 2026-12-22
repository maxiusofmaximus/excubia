import 'package:flutter/material.dart';
import '../core/session.dart';
import 'chat_screen.dart' show Md;
import 'theme.dart';

/// La revisión del juez: en qué quedó el trabajo, las tres partes revisadas y cada problema concreto.
class VerdictCard extends StatelessWidget {
  const VerdictCard({super.key, required this.verdict, this.onFix});
  final VerdictEntry verdict;
  final VoidCallback? onFix;

  static (String, Color) _mark(String? v) => switch (v) { 'bien' => ('✓', Noche.done), 'mal' => ('✕', Noche.blocked), 'revisar' => ('!', Noche.accent), _ => ('–', Noche.muted) };

  @override
  Widget build(BuildContext context) {
    final v = verdict;
    final (label, color) = v.error
        ? ('Sin revisar', Noche.muted)
        : v.arregla
            ? ('Devuelto a Alfred', Noche.accent)
            : switch (v.veredicto) { 'bien' => ('Aprobado', Noche.done), 'mal' => ('Te necesita', Noche.blocked), _ => ('Con notas', Noche.accent) };
    const small = TextStyle(fontSize: 12, color: Noche.muted);
    return Container(
      margin: const EdgeInsets.only(left: 52, top: 10),
      padding: const EdgeInsets.all(12),
      color: Noche.surface,
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
          Text(label, style: TextStyle(fontWeight: FontWeight.w700, color: color)),
          if (!v.error) Text('Revisión · ${v.juez}', style: small),
        ]),
        const SizedBox(height: 6),
        Md(v.resumen),
        if (v.areas.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Wrap(spacing: 12, children: [
              for (final (id, name) in const [('correccion', 'Corrección'), ('seguridad', 'Seguridad'), ('privacidad', 'Privacidad')])
                Text.rich(TextSpan(children: [TextSpan(text: '${_mark(v.areas[id]).$1} ', style: TextStyle(color: _mark(v.areas[id]).$2, fontWeight: FontWeight.w700)), TextSpan(text: name)]), style: const TextStyle(fontSize: 12)),
            ]),
          ),
        for (final h in v.hallazgos)
          if (h.que != v.resumen || h.arreglo.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text.rich(TextSpan(children: [TextSpan(text: h.grave ? 'Grave: ' : 'Leve: ', style: TextStyle(color: h.grave ? Noche.blocked : Noche.accent, fontWeight: FontWeight.w700)), TextSpan(text: h.que)])),
                if (h.arreglo.isNotEmpty) Text(h.arreglo, style: small),
                if (h.archivo.isNotEmpty) Text(h.archivo, style: small.copyWith(fontFamily: 'monospace')),
              ]),
            ),
        if (v.sinComprobar.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: Text('Sin comprobar: ${v.sinComprobar}', style: small)),
        if (onFix != null) TextButton(key: const Key('arreglar'), onPressed: onFix, child: const Text('Pedir a Alfred que lo arregle')),
      ]),
    );
  }
}
