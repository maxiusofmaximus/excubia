import 'package:flutter/material.dart';

import '../core/client.dart';
import '../core/controller.dart';
import 'alerts_ui.dart';
import 'decision_card.dart';
import 'permissions_screen.dart';
import 'profile_screen.dart';
import 'screen_view.dart';
import 'theme.dart';

/// Inicio del móvil: lo que te necesita primero, lo que está en marcha y las conversaciones por proyecto.
/// Abrir una aquí no cambia lo que ve el PC.
class HomeScreen extends StatelessWidget {
  const HomeScreen({super.key, required this.conversation, required this.onUnpair});
  final Conversation conversation;
  final VoidCallback onUnpair;

  Conversation get c => conversation;

  static String _base(String p) => p.split(RegExp(r'[\\/]')).where((x) => x.isNotEmpty).lastOrNull ?? p;

  Future<void> _new(BuildContext context) async {
    final picked = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: Noche.surface,
      builder: (_) => SafeArea(
        child: ListView(shrinkWrap: true, children: [
          const Padding(padding: EdgeInsets.all(16), child: Text('¿EN QUÉ CARPETA?', style: TextStyle(fontWeight: FontWeight.w900))),
          // Para hablar o preguntar, sin trabajar en ninguna carpeta.
          ListTile(
            key: const Key('sin-carpeta'),
            leading: const Icon(Icons.chat_bubble_outline),
            title: const Text('Sin carpeta'),
            subtitle: const Text('Para hablar o preguntar: Alfred conversa y busca, pero no cambia archivos', style: TextStyle(fontSize: 11, color: Noche.muted)),
            onTap: () => Navigator.of(context).pop(''),
          ),
          if (c.folders.isEmpty)
            const Padding(padding: EdgeInsets.fromLTRB(16, 4, 16, 16), child: Text('No hay carpetas concedidas. Concede una en el PC (Excubia → Carpetas).', style: TextStyle(color: Noche.muted))),
          for (final f in c.folders)
            ListTile(title: Text(_base(f)), subtitle: Text(f, style: const TextStyle(fontSize: 11, color: Noche.muted)), onTap: () => Navigator.of(context).pop(f)),
        ]),
      ),
    );
    if (picked != null) c.startNew(picked);
  }

  Widget _section(String label) => Padding(
        padding: const EdgeInsets.fromLTRB(4, 18, 4, 8),
        child: Text(label, style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w800, letterSpacing: 1, color: Noche.muted)),
      );

  /// Cabecera de un grupo: si la carpeta es un proyecto, su objetivo y avance (abre el tablero).
  Widget _projectHeader(String name, String folder) {
    final p = c.projectOf(folder);
    if (p == null) return _section(name.toUpperCase());
    return Padding(
      padding: const EdgeInsets.only(top: 18, bottom: 8),
      child: InkWell(
        key: Key('proyecto-$name'),
        onTap: () => c.viewProject(folder),
        child: Container(
          padding: const EdgeInsets.all(12),
          color: Noche.surface,
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Expanded(child: Text(name.toUpperCase(), style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w800, letterSpacing: 1, color: Noche.text))),
              Text('${p.progress}%', style: const TextStyle(fontFamily: 'monospace', fontWeight: FontWeight.w800)),
              const Icon(Icons.chevron_right, size: 18, color: Noche.muted),
            ]),
            const SizedBox(height: 4),
            Text('«${p.goal}»', maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12, color: Noche.muted)),
            const SizedBox(height: 6),
            LinearProgressIndicator(value: p.progress / 100, minHeight: 4, color: Noche.accent, backgroundColor: Noche.raised),
          ]),
        ),
      ),
    );
  }

  Widget _tile(ConversationInfo x, {bool needsYou = false}) => Container(
        margin: const EdgeInsets.only(bottom: 8),
        decoration: BoxDecoration(color: Noche.raised, border: needsYou ? const Border(left: BorderSide(color: Noche.blocked, width: 3)) : null),
        child: ListTile(
          key: Key('conversacion-${x.id}'),
          onTap: () => c.open(x.id),
          title: Text(x.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700)),
          subtitle: Text(
            needsYou ? '${x.project} · Alfred espera tu permiso' : (x.last ?? x.project),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontSize: 12, color: Noche.muted),
          ),
          trailing: x.running
              ? const Icon(Icons.circle, size: 10, color: Noche.working)
              : x.pending > 0
                  ? Container(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                      color: Noche.blocked,
                      child: Text('${x.pending}', style: const TextStyle(color: Noche.onAccent, fontWeight: FontWeight.w900)),
                    )
                  : null,
        ),
      );

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: c,
        builder: (context, _) {
          // Te necesita: los permisos que esperan y, de una en una, las decisiones de todas las conversaciones.
          final waiting = c.list.where((x) => x.approvals > 0).toList();
          final all = [for (final x in c.list) for (final d in x.decisions) (d: d, conv: x)];
          final queue = [...all.where((e) => !c.later.contains(e.d.id)), ...all.where((e) => c.later.contains(e.d.id))];
          final running = c.list.where((x) => x.running && x.approvals == 0).toList();
          final byProject = <String, List<ConversationInfo>>{};
          for (final x in c.list) {
            byProject.putIfAbsent(x.project, () => []).add(x);
          }
          return Scaffold(
            floatingActionButton: FloatingActionButton.extended(
              key: const Key('nueva'),
              onPressed: () => _new(context),
              backgroundColor: Noche.accent,
              foregroundColor: Noche.onAccent,
              icon: const Icon(Icons.add),
              label: const Text('Nueva conversación', style: TextStyle(fontWeight: FontWeight.w800)),
            ),
            body: SafeArea(
              child: RefreshIndicator(
                onRefresh: c.refreshList,
                child: ListView(padding: const EdgeInsets.fromLTRB(16, 12, 16, 96), children: [
                  Row(children: [
                    const Slab(child: Text('EXCUBIA', style: TextStyle(fontWeight: FontWeight.w900, fontSize: 18, color: Noche.onAccent))),
                    const Spacer(),
                    Text(
                      c.link == Link.live ? '● PC conectado' : c.link == Link.connecting ? 'Conectando…' : 'Sin conexión',
                      style: TextStyle(fontSize: 12, color: c.link == Link.live ? Noche.done : Noche.muted),
                    ),
                    PopupMenuButton<String>(
                      onSelected: (v) => switch (v) {
                        'olvidar' => onUnpair(),
                        'avisos' => showAlertsSheet(context),
                        'pantalla' => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ScreenView(feed: ClientScreen(c.client)))),
                        'permisos' => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => PermissionsScreen(conversation: c))),
                        'perfil' => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ProfileScreen(conversation: c))),
                        _ => c.reconnectNow(),
                      },
                      itemBuilder: (_) => const [
                        PopupMenuItem(value: 'pantalla', child: Text('Ver la pantalla del PC')),
                        PopupMenuItem(value: 'perfil', child: Text('Sobre ti')),
                        PopupMenuItem(value: 'permisos', child: Text('Permisos')),
                        PopupMenuItem(value: 'avisos', child: Text('Avisos en este celular')),
                        PopupMenuItem(value: 'reconectar', child: Text('Reconectar')),
                        PopupMenuItem(value: 'olvidar', child: Text('Olvidar este PC')),
                      ],
                    ),
                  ]),
                  const AlertsOffer(),
                  if (waiting.isNotEmpty || queue.isNotEmpty || c.list.any((x) => x.ready > 0)) ...[
                    _section('TE NECESITA · ${waiting.length + queue.length}'),
                    for (final x in waiting) _tile(x, needsYou: true),
                    for (final x in c.list.where((x) => x.ready > 0))
                      Padding(
                        padding: const EdgeInsets.only(bottom: 8),
                        child: SavedAnswers(
                          count: x.ready,
                          left: x.pending,
                          working: x.running,
                          onSend: () async {
                            final err = await c.sendAnswers(x.id);
                            if (err != null && context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(err)));
                          },
                        ),
                      ),
                    if (queue.isNotEmpty)
                      DecisionCard(
                        key: Key('cola-${queue.first.d.id}'),
                        decision: queue.first.d,
                        total: queue.length,
                        where: '${queue.first.conv.project} · ${queue.first.conv.title}',
                        onOpen: () => c.open(queue.first.conv.id),
                        onAnswer: (t) => c.decide(queue.first.d.id, t, conversationId: queue.first.conv.id),
                        onDismiss: () => c.dismiss(queue.first.d.id, conversationId: queue.first.conv.id),
                        onLater: () => c.postpone(queue.first.d.id),
                        onError: (m) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(m))),
                      ),
                  ],
                  if (running.isNotEmpty) ...[_section('EN MARCHA'), for (final x in running) _tile(x)],
                  for (final e in byProject.entries) ...[
                    _projectHeader(e.key, e.value.first.folder),
                    for (final x in e.value) _tile(x),
                  ],
                  if (c.list.isEmpty && c.link == Link.live)
                    const Padding(
                      padding: EdgeInsets.only(top: 48),
                      child: Text('Aún no hay conversaciones. Empieza una con el botón de abajo.', textAlign: TextAlign.center, style: TextStyle(color: Noche.muted)),
                    ),
                ]),
              ),
            ),
          );
        },
      );
}
