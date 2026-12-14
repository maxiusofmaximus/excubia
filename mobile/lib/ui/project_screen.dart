import 'package:flutter/material.dart';

import '../core/controller.dart';
import 'theme.dart';

/// El tablero de un proyecto en el móvil: objetivo, avance y tareas por estado. Tocar una tarea o una
/// decisión abre la conversación donde se lleva.
class ProjectScreen extends StatelessWidget {
  const ProjectScreen({super.key, required this.conversation});
  final Conversation conversation;

  static const _columns = [('pendiente', 'POR HACER'), ('en curso', 'EN CURSO'), ('para revisar', 'PARA REVISAR'), ('hecho', 'HECHO')];

  Widget _label(String t, {Color color = Noche.muted}) => Padding(
        padding: const EdgeInsets.fromLTRB(4, 18, 4, 8),
        child: Text(t, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w800, letterSpacing: 1, color: color)),
      );

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: conversation,
        builder: (context, _) {
          final c = conversation;
          final p = c.projectOf(c.viewingProject);
          return PopScope(
            canPop: false,
            onPopInvokedWithResult: (didPop, _) {
              if (!didPop) c.viewProject(null);
            },
            child: Scaffold(
              body: SafeArea(
                child: p == null
                    ? const Center(child: CircularProgressIndicator())
                    : ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 32), children: [
                        Row(children: [
                          IconButton(key: const Key('volver-proyecto'), onPressed: () => c.viewProject(null), icon: const Icon(Icons.arrow_back)),
                          Expanded(child: Text(p.name.toUpperCase(), style: const TextStyle(fontWeight: FontWeight.w900, fontSize: 16))),
                          Text('${p.progress}%', style: const TextStyle(fontFamily: 'monospace', fontWeight: FontWeight.w800)),
                        ]),
                        if (p.plan)
                          Container(
                            key: const Key('modo-plan'),
                            margin: const EdgeInsets.only(top: 8),
                            padding: const EdgeInsets.all(12),
                            decoration: const BoxDecoration(color: Noche.surface, border: Border(left: BorderSide(color: Noche.accent, width: 4))),
                            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                              const Text('Modo plan. Alfred lee, propone el tablero y te pregunta lo que haya que definir; no cambia nada hasta que apruebes el plan.'),
                              const SizedBox(height: 8),
                              FilledButton(
                                key: const Key('aprobar-plan'),
                                onPressed: () async {
                                  final err = await c.approvePlan(p.folder);
                                  if (err != null && context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(err)));
                                },
                                child: const Text('Aprobar plan y empezar'),
                              ),
                            ]),
                          ),
                        _label('OBJETIVO'),
                        Text('«${p.goal}»', style: const TextStyle(fontSize: 16)),
                        const SizedBox(height: 10),
                        LinearProgressIndicator(value: p.progress / 100, minHeight: 6, color: Noche.accent, backgroundColor: Noche.raised),
                        if (p.forYou.isNotEmpty) ...[
                          _label('PARA TI · ${p.forYou.length}', color: Noche.blocked),
                          for (final d in p.forYou)
                            Container(
                              margin: const EdgeInsets.only(bottom: 8),
                              decoration: const BoxDecoration(color: Noche.raised, border: Border(left: BorderSide(color: Noche.blocked, width: 3))),
                              child: ListTile(title: Text(d.pregunta), onTap: () => c.open(d.conversationId)),
                            ),
                        ],
                        for (final (state, label) in _columns) ...[
                          _label('$label · ${p.tasks.where((t) => t.estado == state).length}'),
                          for (final t in p.tasks.where((t) => t.estado == state))
                            Container(
                              margin: const EdgeInsets.only(bottom: 6),
                              color: Noche.raised,
                              child: ListTile(
                                dense: true,
                                title: Text(t.titulo, style: TextStyle(decoration: state == 'hecho' ? TextDecoration.lineThrough : null)),
                                onTap: t.conversationId == null ? null : () => c.open(t.conversationId!),
                              ),
                            ),
                        ],
                        if (p.tasks.isEmpty)
                          const Padding(padding: EdgeInsets.only(top: 16), child: Text('Alfred todavía no ha propuesto el tablero.', style: TextStyle(color: Noche.muted))),
                        if (p.decided.isNotEmpty)
                          ExpansionTile(
                            key: const Key('decisiones-tomadas'),
                            tilePadding: EdgeInsets.zero,
                            title: Text('DECISIONES TOMADAS · ${p.decided.length}', style: const TextStyle(fontWeight: FontWeight.w900, fontSize: 12, color: Noche.muted)),
                            children: [
                              for (final d in p.decided.reversed)
                                Container(
                                  margin: const EdgeInsets.only(bottom: 6),
                                  color: Noche.raised,
                                  child: ListTile(dense: true, title: Text(d.pregunta, style: const TextStyle(color: Noche.muted)), subtitle: Text('${d.respuesta} · ${d.fecha}', style: const TextStyle(color: Noche.text, fontWeight: FontWeight.w700))),
                                ),
                            ],
                          ),
                      ]),
              ),
            ),
          );
        },
      );
}
