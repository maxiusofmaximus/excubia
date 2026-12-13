import 'package:flutter/material.dart';

import '../core/client.dart';
import '../core/controller.dart';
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
    if (c.folders.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('No hay carpetas concedidas. Concede una en el PC (Excubia → Carpetas).')));
      return;
    }
    final picked = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: Noche.surface,
      builder: (_) => SafeArea(
        child: ListView(shrinkWrap: true, children: [
          const Padding(padding: EdgeInsets.all(16), child: Text('¿EN QUÉ CARPETA?', style: TextStyle(fontWeight: FontWeight.w900))),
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
            needsYou ? '${x.project} · ${x.pending} ${x.pending == 1 ? 'decisión' : 'decisiones'}' : (x.last ?? x.project),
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
          final needsYou = c.list.where((x) => x.pending > 0).toList();
          final running = c.list.where((x) => x.running && x.pending == 0).toList();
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
                      onSelected: (v) => v == 'olvidar' ? onUnpair() : c.reconnectNow(),
                      itemBuilder: (_) => const [
                        PopupMenuItem(value: 'reconectar', child: Text('Reconectar')),
                        PopupMenuItem(value: 'olvidar', child: Text('Olvidar este PC')),
                      ],
                    ),
                  ]),
                  if (needsYou.isNotEmpty) ...[_section('TE NECESITA'), for (final x in needsYou) _tile(x, needsYou: true)],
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
