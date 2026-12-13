import 'package:flutter/material.dart';

import '../core/client.dart';
import '../core/controller.dart';
import '../core/session.dart';
import 'theme.dart';

const _face = {
  Status.idle: 'neutral',
  Status.working: 'working',
  Status.blocked: 'thinking',
  Status.done: 'done',
  Status.failed: 'error',
};
const _label = {
  Status.idle: 'Listo',
  Status.working: 'Trabajando…',
  Status.blocked: 'Te necesita',
  Status.done: 'Terminado',
  Status.failed: 'Falló',
};
const _color = {
  Status.idle: Noche.muted,
  Status.working: Noche.working,
  Status.blocked: Noche.blocked,
  Status.done: Noche.done,
  Status.failed: Noche.blocked,
};

class ChatScreen extends StatefulWidget {
  const ChatScreen({super.key, required this.conversation, required this.onUnpair});
  final Conversation conversation;
  final VoidCallback onUnpair;
  @override
  State<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends State<ChatScreen> {
  final _text = TextEditingController();
  final _scroll = ScrollController();

  Conversation get c => widget.conversation;

  void _toast(String? message) {
    if (message != null && mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
  }

  Future<void> _send() async {
    final t = _text.text.trim();
    if (t.isEmpty) return;
    _text.clear();
    FocusScope.of(context).unfocus(); // que el teclado no tape la respuesta de Alfred
    _toast(await c.send(t));
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: c,
        builder: (context, _) {
          final s = c.session;
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (_scroll.hasClients) _scroll.jumpTo(_scroll.position.maxScrollExtent);
          });
          return Scaffold(
            body: SafeArea(
              child: Column(children: [
                _header(s),
                if (c.link != Link.live) _linkBanner(),
                Expanded(
                  child: ListView(
                    controller: _scroll,
                    padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
                    children: [
                      if (s.thread.isEmpty && c.link == Link.live)
                        const Padding(
                          padding: EdgeInsets.only(top: 40),
                          child: Text('Sin conversación todavía. Pídele algo a Alfred; trabajará en la carpeta elegida en el PC.',
                              textAlign: TextAlign.center, style: TextStyle(color: Noche.muted)),
                        ),
                      ..._thread(s),
                      ..._nextDecision(s),
                      for (final a in s.approvals) _approval(a),
                      for (final p in s.problems) _note('A Alfred le falta algo: ${p.que}', p.porque, Noche.blocked),
                      if (s.check != null)
                        _note(s.check!.ok ? 'Comprobación final: las pruebas pasan' : 'Comprobación final: las pruebas fallan', s.check!.command,
                            s.check!.ok ? Noche.done : Noche.blocked),
                      if (s.engineError != null)
                        Padding(
                          padding: const EdgeInsets.only(top: 12),
                          child: Slab(
                            color: Noche.blocked,
                            child: Text('${s.engineError!.titulo}\n${s.engineError!.queHacer}', style: const TextStyle(color: Noche.onAccent, fontWeight: FontWeight.w700)),
                          ),
                        ),
                    ],
                  ),
                ),
                _composer(),
              ]),
            ),
          );
        },
      );

  Widget _header(Session s) => Padding(
        padding: const EdgeInsets.fromLTRB(14, 10, 10, 6),
        child: Slab(
          color: Noche.raised,
          padding: const EdgeInsets.fromLTRB(16, 8, 8, 8),
          child: Row(children: [
            AlfredFace(face: _face[s.status]!, size: 40),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                const Text('ALFRED', style: TextStyle(fontWeight: FontWeight.w900, fontSize: 16, color: Noche.text)),
                Text(_base(c.nextFolder ?? s.folder) ?? 'Carpeta del PC', key: const Key('carpeta'),
                    maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontFamily: 'monospace', fontSize: 11, color: Noche.muted)),
              ]),
            ),
            Text(_label[s.status]!, key: const Key('estado'), style: TextStyle(color: _color[s.status], fontWeight: FontWeight.w800)),
            PopupMenuButton<String>(
              onSelected: (v) => v == 'olvidar' ? widget.onUnpair() : _pickProject(),
              itemBuilder: (_) => const [
                PopupMenuItem(value: 'proyectos', child: Text('Proyectos')),
                PopupMenuItem(value: 'olvidar', child: Text('Olvidar este PC')),
              ],
            ),
          ]),
        ),
      );

  static String? _base(String? p) => p?.split(RegExp(r'[\\/]')).where((x) => x.isNotEmpty).lastOrNull;

  /// Los proyectos del PC, como la lista de chats, con las decisiones que esperan respuesta.
  Future<void> _pickProject() async {
    List<Project> list;
    try {
      list = await c.projects();
    } on Object catch (e) {
      _toast(e.toString());
      return;
    }
    if (!mounted) return;
    if (list.isEmpty) {
      _toast('No hay proyectos. Concede una carpeta en el PC (Excubia → Carpetas).');
      return;
    }
    final picked = await showModalBottomSheet<String>(
      context: context,
      backgroundColor: Noche.surface,
      isScrollControlled: true,
      builder: (_) => SafeArea(
        child: ListView(shrinkWrap: true, children: [
          const Padding(padding: EdgeInsets.all(16), child: Text('PROYECTOS', style: TextStyle(fontWeight: FontWeight.w900))),
          for (final p in list)
            ListTile(
              key: Key('proyecto-${p.name}'),
              selected: p.current,
              title: Row(children: [
                Flexible(child: Text(p.name, overflow: TextOverflow.ellipsis)),
                if (p.running) const Padding(padding: EdgeInsets.only(left: 6), child: Icon(Icons.circle, size: 8, color: Noche.working)),
              ]),
              subtitle: p.last == null ? null : Text(p.last!, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12, color: Noche.muted)),
              trailing: p.pending > 0
                  ? Container(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                      color: Noche.blocked,
                      child: Text('${p.pending}', style: const TextStyle(color: Noche.onAccent, fontWeight: FontWeight.w900)),
                    )
                  : null,
              onTap: () => Navigator.of(context).pop(p.folder),
            ),
        ]),
      ),
    );
    if (picked != null) {
      final err = await c.openProject(picked);
      if (err != null) _toast(err);
    }
  }

  /// De una en una, como una conversación: la siguiente aparece al responder.
  Iterable<Widget> _nextDecision(Session s) sync* {
    final queue = [...s.decisions.where((d) => !c.later.contains(d.id)), ...s.decisions.where((d) => c.later.contains(d.id))];
    if (queue.isNotEmpty) yield _decision(queue.first, queue.length);
  }

  /// Una decisión pendiente del proyecto: opciones o respuesta libre.
  Widget _decision(Decision d, int total) {
    final text = TextEditingController();
    Future<void> send(String v) async {
      if (v.trim().isEmpty) return;
      FocusScope.of(context).unfocus();
      final err = await c.decide(d.id, v.trim());
      if (err != null) _toast(err);
    }

    return Padding(
      key: Key('decision-${d.id}'),
      padding: const EdgeInsets.only(top: 14),
      child: Container(
        decoration: BoxDecoration(color: Noche.surface, border: Border.all(color: Noche.text, width: 2)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: Noche.text, width: 2))),
            child: Row(children: [
              const Expanded(child: Text('TU DECISIÓN', style: TextStyle(fontWeight: FontWeight.w900))),
              if (total > 1) Text('1 de $total', key: const Key('decision-cuenta'), style: const TextStyle(fontFamily: 'monospace', fontSize: 12, color: Noche.muted)),
            ]),
          ),
          Padding(
            padding: const EdgeInsets.all(14),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(d.pregunta, style: const TextStyle(fontWeight: FontWeight.w700)),
              const SizedBox(height: 10),
              Wrap(spacing: 8, runSpacing: 8, children: [
                for (final o in d.opciones) OutlinedButton(onPressed: () => send(o), child: Text(o)),
              ]),
              TextField(
                controller: text,
                decoration: InputDecoration(hintText: d.opciones.isEmpty ? 'Tu respuesta' : '…o responde con tus palabras'),
                onSubmitted: send,
              ),
              Row(children: [
                if (total > 1) TextButton(onPressed: () => c.postpone(d.id), child: const Text('Después')),
                TextButton(
                  onPressed: () async {
                    final err = await c.dismiss(d.id);
                    if (err != null) _toast(err);
                  },
                  child: const Text('Descartar'),
                ),
              ]),
            ]),
          ),
        ]),
      ),
    );
  }

  Widget _linkBanner() => Material(
        color: Noche.surface,
        child: InkWell(
          onTap: c.reconnectNow,
          child: Padding(
            padding: const EdgeInsets.all(10),
            child: Text(
              c.link == Link.connecting ? 'Conectando con el PC…' : 'Sin conexión con el PC (¿está abierto Excubia?). Toca para reintentar.',
              style: const TextStyle(color: Noche.muted),
            ),
          ),
        ),
      );

  Iterable<Widget> _thread(Session s) sync* {
    var firstOfRun = true;
    for (final e in s.thread) {
      switch (e) {
        case UserEntry(:final text):
          firstOfRun = true;
          yield Align(
            alignment: Alignment.centerRight,
            child: Padding(
              padding: const EdgeInsets.only(top: 14, left: 48),
              child: Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
                const AuthorTag('Tú', color: Noche.accent, ink: Noche.onAccent),
                const SizedBox(height: 4),
                Bubble(color: Noche.pale, mirror: true, child: Text(text, style: const TextStyle(color: Noche.onPale, fontWeight: FontWeight.w600))),
              ]),
            ),
          );
        case ToolEntry(:final name, :final summary):
          yield Padding(
            padding: const EdgeInsets.only(left: 52, top: 6),
            child: Text.rich(
              TextSpan(children: [
                TextSpan(text: '$name ', style: const TextStyle(color: Noche.accent)),
                TextSpan(text: summary),
              ]),
              style: const TextStyle(fontFamily: 'monospace', fontSize: 12, color: Noche.muted),
              overflow: TextOverflow.ellipsis,
            ),
          );
        case AgentEntry(:final text):
          final first = firstOfRun;
          firstOfRun = false;
          yield Padding(
            padding: EdgeInsets.only(top: first ? 14 : 8, right: 24),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              first ? const AlfredFace(face: 'neutral', size: 40) : const SizedBox(width: 40),
              const SizedBox(width: 12),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  if (first) ...[const AuthorTag('Alfred'), const SizedBox(height: 4)],
                  Bubble(child: Text(text)),
                ]),
              ),
            ]),
          );
      }
    }
  }

  Widget _approval(Approval a) => Container(
        key: Key('tarjeta-${a.id}'),
        margin: const EdgeInsets.only(top: 16),
        decoration: BoxDecoration(color: Noche.surface, border: Border.all(color: Noche.text, width: 2), boxShadow: const [BoxShadow(color: Noche.hard, offset: Offset(5, 5))]),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            decoration: const BoxDecoration(border: Border(bottom: BorderSide(color: Noche.text, width: 2))),
            child: Row(children: [
              const Expanded(child: Text('¿LO PERMITES?', style: TextStyle(fontWeight: FontWeight.w900))),
              Text(a.tool, style: const TextStyle(fontFamily: 'monospace', fontSize: 12, color: Noche.muted)),
            ]),
          ),
          Padding(
            padding: const EdgeInsets.all(14),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              if (a.context != null) ...[
                Container(
                  padding: const EdgeInsets.only(left: 10),
                  decoration: const BoxDecoration(border: Border(left: BorderSide(color: Noche.accent, width: 2))),
                  child: Text('Alfred: ${a.context}', style: const TextStyle(fontStyle: FontStyle.italic, color: Noche.muted)),
                ),
                const SizedBox(height: 8),
              ],
              Text(a.reason),
              const SizedBox(height: 8),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(10),
                color: Noche.raised,
                child: Text(a.summary, style: const TextStyle(fontFamily: 'monospace', fontSize: 12)),
              ),
              const SizedBox(height: 10),
              Wrap(spacing: 8, runSpacing: 6, children: [
                FilledButton(key: Key('permitir-${a.id}'), onPressed: () async => _toast(await c.answer(a.id, allow: true)), child: const Text('Permitir')),
                if (a.canAlways)
                  OutlinedButton(onPressed: () async => _toast(await c.answer(a.id, allow: true, always: true)), child: const Text('Siempre en este proyecto')),
                TextButton(onPressed: () async => _toast(await c.answer(a.id, allow: false)), child: const Text('Rechazar')),
              ]),
            ]),
          ),
        ]),
      );

  Widget _note(String title, String detail, Color color) => Container(
        margin: const EdgeInsets.only(top: 12),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: Noche.surface, border: Border(left: BorderSide(color: color, width: 4))),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(title, style: const TextStyle(fontWeight: FontWeight.w700)),
          if (detail.isNotEmpty) Text(detail, style: const TextStyle(color: Noche.muted, fontSize: 13)),
        ]),
      );

  Widget _composer() => Padding(
        padding: const EdgeInsets.fromLTRB(16, 6, 16, 14),
        child: Slab(
          color: Noche.pale,
          padding: const EdgeInsets.fromLTRB(20, 2, 6, 2),
          child: Row(children: [
            Expanded(
              child: TextField(
                key: const Key('mensaje'),
                controller: _text,
                minLines: 1,
                maxLines: 4,
                style: const TextStyle(color: Noche.onPale, fontWeight: FontWeight.w600),
                decoration: const InputDecoration(border: InputBorder.none, hintText: 'Mensaje a Alfred', hintStyle: TextStyle(color: Color(0xAA0B1426))),
                onSubmitted: (_) => _send(),
              ),
            ),
            IconButton(key: const Key('enviar'), onPressed: _send, icon: const Icon(Icons.arrow_upward, color: Noche.onPale)),
          ]),
        ),
      );
}
