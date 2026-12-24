import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';

import 'package:file_picker/file_picker.dart';
import 'package:record/record.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/attachments.dart';
import '../core/controller.dart';
import 'photos.dart';
import '../core/voice.dart';
import '../core/session.dart';
import 'decision_card.dart';
import 'verdict_card.dart';
import 'theme.dart';
import 'waiting.dart';
import 'mail_card.dart';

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

  @override
  void dispose() {
    unawaited(_recSub?.cancel());
    unawaited(_rec.dispose());
    _text.dispose();
    super.dispose();
  }
  final _scroll = ScrollController();

  /// Mientras Alfred trabaja, las decisiones esperan plegadas en una barra hasta que la tocas.
  bool _showDecisions = false;

  bool _busy(Session s) => s.status == Status.working || s.status == Status.blocked;

  Conversation get c => widget.conversation;

  void _toast(String? message) {
    if (message != null && mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
  }

  /// Dictado: se graba aquí y se pasa a texto en el PC (whisper.cpp local, la voz no sale de casa).
  final AudioRecorder _rec = AudioRecorder();
  final List<int> _pcm = [];
  StreamSubscription<List<int>>? _recSub;
  String? _voice; // qué está pasando con el dictado, para mostrarlo encima del cuadro de escribir

  Future<void> _dictate() async {
    if (_recSub != null) return _finishDictation();
    if (!await _rec.hasPermission()) return _toast('Excubia necesita el micrófono para dictar (Ajustes del celular › Apps › Excubia › Permisos).');
    _pcm.clear();
    final stream = await _rec.startStream(const RecordConfig(encoder: AudioEncoder.pcm16bits, sampleRate: dictationRate, numChannels: 1, echoCancel: true, noiseSuppress: true));
    setState(() => _voice = 'Escuchando… toca el micrófono para terminar');
    _recSub = stream.listen(_pcm.addAll);
  }

  Future<void> _finishDictation() async {
    await _rec.stop();
    await _recSub?.cancel();
    _recSub = null;
    if (_pcm.length < dictationRate * 2 ~/ 2) {
      setState(() => _voice = null); // menos de medio segundo: nada que dictar
      return;
    }
    setState(() => _voice = 'Pasando tu voz a texto en el PC…');
    final (said, err) = await c.transcribe(wavFromPcm16(_pcm));
    _pcm.clear();
    if (!mounted) return;
    setState(() => _voice = null);
    if (err != null) return _toast(err);
    if (said == null || said.isEmpty) return _toast('No entendí nada. Prueba a hablar más cerca del micrófono.');
    final t = _text.text.trimRight();
    _text.text = t.isEmpty ? said : '$t $said';
    _text.selection = TextSelection.collapsed(offset: _text.text.length);
  }

  /// Adjuntos del mensaje que se escribe: ya subidos al PC (sus rutas allí).
  final List<Attached> _attached = [];
  bool _uploading = false;

  Future<void> _pick() async {
    final picked = await FilePicker.pickFiles(dialogTitle: 'Archivos para Alfred');
    if (picked.isEmpty) return;
    setState(() => _uploading = true);
    for (final f in picked) {
      if (_attached.length >= maxAttachments) {
        _toast('Como mucho $maxAttachments adjuntos por mensaje.');
        break;
      }
      final (a, err) = await c.upload(f.name, await f.readAsBytes());
      if (a != null) setState(() => _attached.add(a));
      _toast(err);
    }
    if (mounted) setState(() => _uploading = false);
  }

  Future<void> _send() async {
    final typed = _text.text.trim();
    if (typed.isEmpty && _attached.isEmpty) return;
    if (_uploading) return _toast('Espera a que terminen de subir los adjuntos.');
    final t = withAttachments(typed.isEmpty ? 'Te adjunto esto.' : typed, [for (final a in _attached) a.path]);
    setState(_attached.clear);
    _text.clear();
    FocusScope.of(context).unfocus(); // que el teclado no tape la respuesta de Alfred
    _toast(await c.send(t));
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: c,
        builder: (context, _) {
          final s = c.session;
          if (!_busy(s)) _showDecisions = false; // el próximo turno vuelve a empezar plegado
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (_scroll.hasClients) _scroll.jumpTo(_scroll.position.maxScrollExtent);
          });
          return PopScope(
            canPop: false,
            onPopInvokedWithResult: (didPop, _) {
              if (!didPop) c.close();
            },
            child: Scaffold(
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
                      if (s.waiting != null)
                        Waiting(started: true, wait: s.waiting)
                      else if (s.status == Status.working && s.thread.isNotEmpty && s.thread.last is UserEntry)
                        Waiting(started: s.started),
                      if (s.judging != null)
                        Padding(
                          padding: const EdgeInsets.only(left: 52, top: 8),
                          child: Text('${s.judging} está revisando el trabajo…', key: const Key('juzgando'), style: const TextStyle(fontSize: 12, color: Noche.muted)),
                        ),
                      if (s.copyBranch != null) _copyBanner(s),
                      ..._nextDecision(s),
                      for (final a in s.approvals)
                        if (a.mail case final mail?) MailCard(key: Key('tarjeta-${a.id}'), approval: a, mail: mail, onAnswer: ({required allow, always = false, edit}) async => _toast(await c.answer(a.id, allow: allow, always: always, edit: edit))) else _approval(a),
                      for (final p in s.problems) _note(p.stall ? p.que : 'A Alfred le falta algo: ${p.que}', p.porque, p.stall ? Noche.line : Noche.blocked),
                      if (s.check?.missing != null)
                        _note('No pude ejecutar las pruebas: «${s.check!.missing}» no está instalado en este PC',
                            'Instálalo para que Excubia las compruebe (${s.check!.command}).', Noche.muted)
                      else if (s.check != null)
                        _note(s.check!.ok ? '✓ Las pruebas del proyecto pasan' : 'Las pruebas del proyecto fallan', s.check!.command,
                            s.check!.ok ? Noche.done : Noche.blocked),
                      if (s.engineError != null)
                        Padding(
                          padding: const EdgeInsets.only(top: 12),
                          child: Slab(
                            color: Noche.blocked,
                            child: Text('${s.engineError!.titulo}\n${s.engineError!.queHacer}', style: const TextStyle(color: Noche.onAccent, fontWeight: FontWeight.w700)),
                          ),
                        ),
                      if (!_busy(s)) ..._costLine(),
                      if (!_busy(s) && s.contextPct != null) _contextLine(s.contextPct!),
                    ],
                  ),
                ),
                _composer(),
              ]),
            ),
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
            IconButton(key: const Key('volver'), onPressed: c.close, icon: const Icon(Icons.arrow_back), tooltip: 'Conversaciones'),
            AlfredFace(face: _face[s.status]!, size: 40),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                // El título de la conversación: con varias abiertas, sabes en cuál estás.
                Text(c.list.where((x) => x.id == c.openId).firstOrNull?.title ?? 'ALFRED',
                    key: const Key('titulo'), maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w900, fontSize: 16, color: Noche.text)),
                // Carpeta y estado debajo: el título se queda con todo el ancho.
                Text.rich(
                  TextSpan(children: [
                    TextSpan(text: _isGeneral(s) ? 'Sin carpeta' : _base(s.folder ?? c.newFolder) ?? 'Carpeta del PC', style: const TextStyle(fontFamily: 'monospace', color: Noche.muted)),
                    const TextSpan(text: ' · ', style: TextStyle(color: Noche.muted)),
                    // Hasta que el juez no opina, o si queda algo grave, no está «terminado».
                    TextSpan(text: s.status == Status.done && s.judging != null ? 'En revisión…' : _label[_shown(s)]!, style: TextStyle(color: _color[s.status == Status.done && s.judging != null ? Status.working : _shown(s)], fontWeight: FontWeight.w800)),
                  ]),
                  key: const Key('carpeta'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 12),
                ),
              ]),
            ),
            if (c.openId != null && c.projectOf(s.folder) != null)
              IconButton(key: const Key('ver-proyecto'), onPressed: () => c.viewProject(c.projectOf(s.folder)!.folder), icon: const Icon(Icons.view_kanban_outlined), tooltip: 'Ver el proyecto')
            else if (c.openId != null && s.status != Status.working && s.status != Status.blocked)
              IconButton(key: const Key('convertir'), onPressed: () => _convert(s), icon: const Icon(Icons.rocket_launch_outlined), tooltip: 'Convertir en proyecto'),
            if (c.openId != null && !_busy(s))
              IconButton(key: const Key('archivar'), onPressed: _archive, icon: const Icon(Icons.archive_outlined), tooltip: 'Archivar'),
            if (s.status == Status.working || s.status == Status.blocked)
              IconButton(
                key: const Key('parar'),
                onPressed: () async => _toast(await c.stop()),
                icon: const Icon(Icons.stop_circle_outlined, color: Noche.blocked),
                tooltip: 'Parar',
              ),
          ]),
        ),
      );

  /// Alfred trabaja en una copia separada: tu carpeta no cambia hasta que traes los cambios.
  Widget _copyBanner(Session s) => Container(
        margin: const EdgeInsets.only(top: 12),
        padding: const EdgeInsets.all(12),
        decoration: const BoxDecoration(color: Noche.surface, border: Border(left: BorderSide(color: Noche.accent, width: 4))),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('Alfred trabaja en una copia separada (rama ${s.copyBranch}) porque otra conversación estaba cambiando la misma carpeta. Tu carpeta no cambia hasta que traigas los cambios.',
              style: const TextStyle(fontSize: 13)),
          TextButton(
            key: const Key('traer-copia'),
            onPressed: _busy(s) ? null : () async => _toast(await c.bringCopy()),
            child: const Text('Traer los cambios a tu carpeta'),
          ),
        ]),
      );

  /// Archivar: sale de la lista; su archivo se queda guardado en el PC.
  Future<void> _archive() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: Noche.surface,
        title: const Text('¿Archivar esta conversación?'),
        content: const Text('Sale de la lista. Su historial se queda guardado en el PC.', style: TextStyle(color: Noche.muted)),
        actions: [
          TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: const Text('Cancelar')),
          FilledButton(key: const Key('confirmar-archivar'), onPressed: () => Navigator.of(ctx).pop(true), child: const Text('Archivar')),
        ],
      ),
    );
    if (ok == true) _toast(await c.archiveOpen());
  }

  static String _usd(Object? n) {
    final v = n is num ? n.toDouble() : 0.0;
    if (v == 0) return '0 US\$';
    return '${v.toStringAsFixed(v < 0.1 ? 3 : 2).replaceAll('.', ',')} US\$';
  }

  /// Cuánto recuerda ya el motor de esta conversación; casi llena, sugiere empezar otra para un tema nuevo.
  Widget _contextLine(int pct) => Padding(
        key: const Key('memoria'),
        padding: const EdgeInsets.only(top: 6),
        child: Text(
          pct >= 80
              ? 'Memoria de la conversación: $pct %. Casi llena: Alfred la resumirá solo. Para un tema nuevo, mejor una conversación nueva.'
              : 'Memoria de la conversación: $pct %',
          style: TextStyle(fontFamily: 'monospace', fontSize: 11, color: pct >= 80 ? Noche.accent : Noche.muted),
        ),
      );

  /// Lo que costó el último turno y la conversación; al tocarla, hoy y este mes.
  Iterable<Widget> _costLine() sync* {
    final k = c.costs;
    if (k == null || k['turn'] == null) return;
    yield Padding(
      padding: const EdgeInsets.only(top: 12),
      child: InkWell(
        key: const Key('coste'),
        onTap: () => showDialog<void>(
          context: context,
          builder: (ctx) => AlertDialog(
            backgroundColor: Noche.surface,
            title: const Text('Gasto'),
            content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('Hoy: ${_usd(k['today'])}'),
              Text('Este mes: ${_usd(k['month'])}'),
              const SizedBox(height: 10),
              const Text('Precio de API equivalente. Con tu suscripción no se cobra aparte: indica cuánto cupo gasta cada turno.',
                  style: TextStyle(fontSize: 12, color: Noche.muted)),
            ]),
            actions: [TextButton(onPressed: () => Navigator.of(ctx).pop(), child: const Text('Cerrar'))],
          ),
        ),
        child: Text('Este turno ${_usd(k['turn'])} · conversación ${_usd(k['conversation'])} · ver más',
            style: const TextStyle(fontFamily: 'monospace', fontSize: 11, color: Noche.muted)),
      ),
    );
  }

  /// Convertir en proyecto: el objetivo con tus palabras (de entrada, tu primer mensaje).
  Future<void> _convert(Session s) async {
    final first = s.thread.whereType<UserEntry>().firstOrNull?.text ?? '';
    final ctl = TextEditingController(text: first);
    final goal = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: Noche.surface,
        title: const Text('Convertir en proyecto'),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('¿Qué quieres conseguir? Con tus palabras: Alfred lo usará como brújula y propondrá el tablero.', style: TextStyle(color: Noche.muted)),
          const SizedBox(height: 12),
          TextField(key: const Key('objetivo'), controller: ctl, maxLines: 4, minLines: 2),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.of(ctx).pop(), child: const Text('Cancelar')),
          FilledButton(onPressed: () => Navigator.of(ctx).pop(ctl.text.trim()), child: const Text('Crear proyecto')),
        ],
      ),
    );
    if (goal != null && goal.isNotEmpty) _toast(await c.makeProject(goal));
  }

  /// Conversación sin carpeta: la abierta lo es, o la nueva se empezará así.
  bool _isGeneral(Session s) => c.openId == null ? c.newFolder == '' : c.list.where((x) => x.id == c.openId).firstOrNull?.general == true;

  static String? _base(String? p) => p?.split(RegExp(r'[\\/]')).where((x) => x.isNotEmpty).lastOrNull;

  /// De una en una, como una conversación: la siguiente aparece al responder.
  Iterable<Widget> _nextDecision(Session s) sync* {
    final queue = [...s.decisions.where((d) => !c.later.contains(d.id)), ...s.decisions.where((d) => c.later.contains(d.id))];
    if (queue.isNotEmpty && _busy(s) && !_showDecisions) {
      yield Padding(
        padding: const EdgeInsets.only(top: 14),
        child: InkWell(
          key: const Key('ver-decisiones'),
          onTap: () => setState(() => _showDecisions = true),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: const BoxDecoration(color: Noche.surface, border: Border(left: BorderSide(color: Noche.blocked, width: 4))),
            child: Row(children: [
              Expanded(
                child: Text(queue.length == 1 ? '1 decisión te espera · puedes contestarla mientras Alfred trabaja' : '${queue.length} decisiones te esperan · puedes contestarlas mientras Alfred trabaja',
                    style: const TextStyle(fontSize: 13)),
              ),
              const Text('Ver', style: TextStyle(fontWeight: FontWeight.w800, color: Noche.accent)),
            ]),
          ),
        ),
      );
    } else if (queue.isNotEmpty) {
      yield _decision(queue.first, queue.length);
    }
    final cid = c.openId;
    if (s.queued.isNotEmpty && cid != null) {
      // Lo escrito mientras Alfred trabaja: le llega todo junto cuando termine el turno.
      final working = s.status == Status.working || s.status == Status.blocked;
      yield Align(
        alignment: Alignment.centerRight,
        child: Padding(
          padding: const EdgeInsets.only(top: 10),
          child: Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
            for (final q in s.queued)
              Container(
                margin: const EdgeInsets.only(bottom: 4),
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                decoration: BoxDecoration(border: Border.all(color: Noche.muted)),
                child: Text(q, style: const TextStyle(color: Noche.muted)),
              ),
            Row(mainAxisSize: MainAxisSize.min, children: [
              Text(working ? 'En cola: le llega cuando Alfred termine' : 'En cola: le llega al contestar lo que falta',
                  style: const TextStyle(fontSize: 12, color: Noche.muted)),
              TextButton(
                key: const Key('retirar-cola'),
                onPressed: () async => _toast(await c.clearQueue(cid)),
                child: const Text('Retirar'),
              ),
            ]),
          ]),
        ),
      );
    }
    if (s.ready > 0 && cid != null) {
      yield Padding(
        padding: const EdgeInsets.only(top: 10),
        child: SavedAnswers(
          count: s.ready,
          left: s.decisions.length,
          working: s.status == Status.working || s.status == Status.blocked,
          onSend: () async {
            final err = await c.sendAnswers(cid);
            if (err != null) _toast(err);
          },
        ),
      );
    }
  }

  Status _shown(Session s) => s.status == Status.done && needsReview(s) ? Status.blocked : s.status;

  Widget _decision(Decision d, int total) => Padding(
        padding: const EdgeInsets.only(top: 14),
        child: DecisionCard(
          key: Key('tarjeta-${d.id}'),
          decision: d,
          warning: reviewWarning(c.session),
          total: total,
          onAnswer: (t) => c.decide(d.id, t),
          onDismiss: () => c.dismiss(d.id),
          onLater: () => c.postpone(d.id),
          onError: _toast,
        ),
      );

  Widget _linkBanner() => Material(
        color: Noche.surface,
        child: InkWell(
          onTap: c.reconnectNow,
          child: Padding(
            padding: const EdgeInsets.all(10),
            child: Text(
              c.link == Link.connecting ? 'Conectando con el PC…' : 'Sin conexión con el PC. ¿Está abierto Excubia? Si el PC se reinició, mira en él si Excubia avisa de la red. Toca para reintentar.',
              style: const TextStyle(color: Noche.muted),
            ),
          ),
        ),
      );

  Iterable<Widget> _thread(Session s) sync* {
    var firstOfRun = true;
    for (final e in s.thread) {
      switch (e) {
        case UserEntry(:final text, auto: true):
          firstOfRun = true;
          yield Padding(padding: const EdgeInsets.only(left: 52, top: 10), child: Text('↳ $text', style: const TextStyle(fontSize: 12, color: Noche.muted)));
        case UserEntry(:final text):
          firstOfRun = true;
          yield Align(
            alignment: Alignment.centerRight,
            child: Padding(
              padding: const EdgeInsets.only(top: 14, left: 48),
              child: Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
                const AuthorTag('Tú', color: Noche.accent, ink: Noche.onAccent),
                const SizedBox(height: 4),
                Bubble(color: Noche.pale, mirror: true, child: _userBody(text)),
              ]),
            ),
          );
        // Herramientas internas del motor que no dicen nada a la persona.
        case ToolEntry(:final name) when name == 'ToolSearch' || name == 'TodoWrite':
          break;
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
        case VerdictEntry():
          final last = identical(e, s.thread.last);
          yield VerdictCard(
            verdict: e,
            onFix: !e.error && !e.arregla && e.veredicto != 'bien' && last && !_busy(s)
                ? () async => _toast(await c.send('El juez (${e.juez}) revisó tu último trabajo y dice:\n\n«${e.resumen}»\n\n${e.hallazgos.map((h) => '- ${h.archivo.isEmpty ? '' : '${h.archivo}: '}${h.que}\n').join()}\nCompruébalo. Si tiene razón, arréglalo; si no, explícame por qué.'))
                : null,
          );
        case PhotosEntry(:final fotos):
          yield Padding(padding: const EdgeInsets.only(left: 52, top: 10), child: PhotoStrip(fotos, load: c.client.photo));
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
                  Bubble(child: Md(text)),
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
              Text(toolLabel(a.tool), style: const TextStyle(fontFamily: 'monospace', fontSize: 12, color: Noche.muted)),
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

  /// El mensaje de la persona: su texto y, si adjuntó archivos, sus fichas (no las rutas).
  Widget _userBody(String text) {
    final (:body, :files) = parseAttachments(text);
    return Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
      if (body.trim().isNotEmpty) Md(body, color: Noche.onPale, bold: true),
      if (files.isNotEmpty) Padding(padding: EdgeInsets.only(top: body.trim().isEmpty ? 0 : 8), child: _chips(files, Noche.onPale)),
    ]);
  }

  Widget _chips(List<Attached> files, Color ink, {void Function(Attached)? onRemove}) => Wrap(
        key: const Key('adjuntos'),
        spacing: 6,
        runSpacing: 6,
        children: [
          for (final f in files)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              decoration: BoxDecoration(border: Border.all(color: ink.withValues(alpha: 0.35))),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(RegExp(r'\.(png|jpe?g|gif|webp|bmp)$', caseSensitive: false).hasMatch(f.name) ? Icons.image_outlined : Icons.insert_drive_file_outlined, size: 14, color: ink),
                const SizedBox(width: 4),
                ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 180),
                  child: Text(f.name, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12, color: ink, fontWeight: FontWeight.w600)),
                ),
                if (f.size != null) Text('  ${humanSize(f.size)}', style: TextStyle(fontSize: 11, color: ink.withValues(alpha: 0.6))),
                if (onRemove != null)
                  InkWell(onTap: () => onRemove(f), child: Padding(padding: const EdgeInsets.only(left: 4), child: Icon(Icons.close, size: 14, color: ink))),
              ]),
            ),
        ],
      );

  Widget _composer() => Padding(
        padding: const EdgeInsets.fromLTRB(16, 6, 16, 14),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (_voice != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Row(children: [
                if (_recSub != null) const Icon(Icons.fiber_manual_record, size: 12, color: Noche.blocked),
                if (_recSub != null) const SizedBox(width: 6),
                Expanded(child: Text(_voice!, key: const Key('dictado'), style: const TextStyle(fontSize: 13, color: Noche.muted))),
              ]),
            ),
          if (_attached.isNotEmpty || _uploading)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                _chips(_attached, Noche.text, onRemove: (a) => setState(() => _attached.remove(a))),
                if (_uploading) const Padding(padding: EdgeInsets.only(top: 4), child: Text('Subiendo al PC…', style: TextStyle(fontSize: 12, color: Noche.muted))),
              ]),
            ),
          Slab(
          color: Noche.pale,
          padding: const EdgeInsets.fromLTRB(4, 2, 6, 2),
          child: Row(children: [
            IconButton(key: const Key('adjuntar'), tooltip: 'Adjuntar archivos', onPressed: _uploading ? null : _pick, icon: const Icon(Icons.attach_file, color: Noche.onPale)),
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
            IconButton(
              key: const Key('dictar'),
              tooltip: _recSub != null ? 'Terminar de dictar' : 'Dictar',
              onPressed: _voice != null && _recSub == null ? null : _dictate,
              icon: Icon(_recSub != null ? Icons.stop_circle_outlined : Icons.mic_none, color: _recSub != null ? Noche.blocked : Noche.onPale),
            ),
            IconButton(key: const Key('enviar'), onPressed: _send, icon: const Icon(Icons.arrow_upward, color: Noche.onPale)),
          ]),
          ),
        ]),
      );
}

@visibleForTesting
Future<bool> Function(Uri) linkLauncher = (uri) => launchUrl(uri, mode: LaunchMode.externalApplication);

/// Abre un enlace del chat fuera de Excubia (navegador, WhatsApp…). Solo web: nada de otros esquemas.
Future<void> openLink(BuildContext context, String? href) async {
  final uri = Uri.tryParse(href ?? '');
  if (uri == null || !const {'https', 'http'}.contains(uri.scheme)) return;
  final bar = ScaffoldMessenger.maybeOf(context);
  var ok = false;
  try {
    ok = await linkLauncher(uri);
  } on PlatformException {
    ok = false;
  }
  if (!ok) bar?.showSnackBar(const SnackBar(content: Text('No se pudo abrir el enlace')));
}

/// Texto con formato (negritas, listas, tablas, código), como en el PC. Se puede seleccionar para copiar.
class Md extends StatelessWidget {
  const Md(this.text, {super.key, this.color = Noche.text, this.bold = false});
  final String text;
  final Color color;
  final bool bold;

  @override
  Widget build(BuildContext context) {
    final base = TextStyle(color: color, fontWeight: bold ? FontWeight.w600 : FontWeight.w400, height: 1.45);
    // Fondos teñidos con el color del texto: se leen en la burbuja oscura de Alfred y en la crema de la persona.
    final tint = color.withValues(alpha: 0.13);
    final mono = TextStyle(fontFamily: 'monospace', fontSize: 13, color: color, backgroundColor: tint);
    return MarkdownBody(
      data: text,
      selectable: true,
      onTapLink: (_, href, _) => openLink(context, href),
      styleSheet: MarkdownStyleSheet.fromTheme(Theme.of(context)).copyWith(
        p: base,
        listBullet: base,
        a: base.copyWith(fontWeight: FontWeight.w800, decoration: TextDecoration.underline, decorationColor: color),
        strong: base.copyWith(fontWeight: FontWeight.w800),
        h1: base.copyWith(fontSize: 20, fontWeight: FontWeight.w900),
        h2: base.copyWith(fontSize: 18, fontWeight: FontWeight.w900),
        h3: base.copyWith(fontSize: 16, fontWeight: FontWeight.w800),
        code: mono,
        codeblockDecoration: BoxDecoration(color: tint),
        tableHead: base.copyWith(fontWeight: FontWeight.w800),
        tableBody: base,
        tableBorder: TableBorder.all(color: Noche.muted, width: 0.5),
        blockquoteDecoration: const BoxDecoration(border: Border(left: BorderSide(color: Noche.muted, width: 3))),
      ),
    );
  }
}
