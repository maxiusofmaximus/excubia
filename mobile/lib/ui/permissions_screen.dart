import 'package:flutter/material.dart';

import '../core/controller.dart';
import '../core/session.dart';
import 'theme.dart';

const _labels = {
  'Bash:push': 'subir cambios (git push)',
  'Bash:github': 'cambios en GitHub',
  'Bash:desplegar': 'desplegar',
  'Bash:remoto': 'escribir en servicios remotos',
  'Bash:deshacer': 'descartar trabajo de git',
  'Bash:irreversible': 'acciones irreversibles',
  'Bash:publicar': 'publicar paquetes',
  'Bash:instalar': 'instalar programas',
  'Bash:descarga': 'ejecutar código descargado',
  'Bash:sistema': 'cambios del sistema',
};

/// Una regla «permitir siempre» en palabras de la persona (las mismas que en el PC, Folders.tsx).
String ruleLabel(String rule) {
  final known = _labels[rule];
  if (known != null) return known;
  if (rule.startsWith('cmd:')) return 'ejecutar «${rule.substring(4)} …»';
  final mcp = RegExp(r'^tool:mcp__(?:claude_ai_)?(.+?)__(.+)$').firstMatch(rule);
  if (mcp != null) return '${mcp[1]!.replaceAll('_', ' ')}: ${mcp[2]!.replaceAll('_', ' ')}';
  return rule.replaceFirst('tool:', '');
}

/// «Permisos»: dónde trabaja Alfred y lo que tiene permitido siempre. Desde el móvil solo se retira; conceder
/// una carpeta o cambiar las reglas «Nunca» se hace en el PC.
class PermissionsScreen extends StatelessWidget {
  const PermissionsScreen({super.key, required this.conversation});
  final Conversation conversation;

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Permisos')),
        body: ListenableBuilder(
          listenable: conversation,
          builder: (context, _) => PermissionsList(
            permits: conversation.session.permits,
            onRemove: (folder, rule) async {
              final error = await conversation.removeRule(folder, rule);
              if (error != null && context.mounted) {
                ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('No se pudo retirar: $error')));
              }
            },
          ),
        ),
      );
}

class PermissionsList extends StatelessWidget {
  const PermissionsList({super.key, required this.permits, required this.onRemove});
  final List<Permit> permits;
  final void Function(String folder, String rule) onRemove;

  @override
  Widget build(BuildContext context) => ListView(padding: const EdgeInsets.all(16), children: [
        const Text('Lo que Alfred puede hacer siempre sin preguntarte. Si lo retiras, volverá a pedirte permiso.', style: TextStyle(color: Noche.muted)),
        for (final p in permits) ...[
          const SizedBox(height: 18),
          Text(p.folder.isEmpty ? 'Conversaciones sin carpeta' : p.folder, style: const TextStyle(fontWeight: FontWeight.w700)),
          if (p.rules.isEmpty) const Padding(padding: EdgeInsets.only(top: 4), child: Text('Sin permisos permanentes', style: TextStyle(fontSize: 13, color: Noche.muted))),
          for (final r in p.rules)
            Row(children: [
              Expanded(child: Text(ruleLabel(r))),
              TextButton(key: Key('retirar-${p.folder}-$r'), onPressed: () => onRemove(p.folder, r), child: const Text('Retirar')),
            ]),
          for (final n in p.never) Padding(padding: const EdgeInsets.only(top: 4), child: Text('Nunca: $n', style: const TextStyle(fontSize: 13, color: Noche.blocked))),
        ],
        const SizedBox(height: 18),
        const Text('Las carpetas y las reglas «Nunca» se cambian en el PC (Excubia → Carpetas).', style: TextStyle(fontSize: 12, color: Noche.muted)),
      ]);
}
