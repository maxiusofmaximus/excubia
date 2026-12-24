import 'mail.dart';

// Estado de la conversación, derivado solo de los eventos del hub. Es el mismo modelo que el del
// escritorio (app/src/lib/session.ts), pasado a Dart.

enum Status { idle, working, blocked, done, failed }

sealed class Entry {
  const Entry();
}

class UserEntry extends Entry {
  const UserEntry(this.text, {this.fromPhone = false, this.auto = false});
  /// No lo escribió la persona: Excubia devuelve a Alfred lo que encontró el juez.
  final bool auto;
  final String text;
  final bool fromPhone;
}

class AgentEntry extends Entry {
  const AgentEntry(this.text);
  final String text;
}

class ToolEntry extends Entry {
  const ToolEntry(this.name, this.summary);
  final String name;
  final String summary;
}

/// El veredicto del juez (otro motor revisa el turno sin tocar nada).
/// Fotos de lo que Alfred compara; [Photo.referencia]: del mismo modelo, no de esa unidad.
class PhotosEntry extends Entry {
  const PhotosEntry(this.fotos);
  final List<Photo> fotos;
}

class Photo {
  Photo.of(Map<String, dynamic> m)
      : archivo = _s(m, 'archivo'),
        titulo = _s(m, 'titulo'),
        fuente = _s(m, 'fuente'),
        enlace = _s(m, 'enlace'),
        referencia = m['referencia'] != false;
  final String archivo, titulo, fuente, enlace;
  final bool referencia;
}

class VerdictEntry extends Entry {
  const VerdictEntry(this.juez, this.veredicto, this.resumen, {this.error = false, this.arregla = false, this.areas = const {}, this.hallazgos = const [], this.sinComprobar = ''});

  factory VerdictEntry.from(Map<String, dynamic> e) {
    String text(Object? v) => v is String ? v : '';
    final areas = e['areas'];
    final list = e['hallazgos'];
    // Los veredictos antiguos llevaban dentro los comandos bloqueados: en el móvil no aportan nada.
    final resumen = text(e['resumen']).split('_(Al juez se le negó').first.trim();
    return VerdictEntry(text(e['juez']), text(e['veredicto']), resumen,
        error: e['error'] == true,
        arregla: e['arregla'] == true,
        areas: areas is Map ? {for (final a in areas.entries) '${a.key}': text(a.value)} : const {},
        hallazgos: list is List ? [for (final h in list) if (h is Map) (grave: h['nivel'] == 'grave', archivo: text(h['archivo']), que: text(h['que']), arreglo: text(h['arreglo']))] : const [],
        sinComprobar: text(e['sinComprobar']));
  }

  /// Alfred ya lo está corrigiendo solo.
  final bool arregla;
  /// `correccion`, `seguridad` y `privacidad`, cada una con su veredicto.
  final Map<String, String> areas;
  final List<({bool grave, String archivo, String que, String arreglo})> hallazgos;
  final String sinComprobar;
  final String juez;
  /// `bien`, `revisar` o `mal`.
  final String veredicto;
  final String resumen;
  /// El juez no pudo revisar (no es un veredicto).
  final bool error;
}

class Approval {
  const Approval({required this.id, required this.tool, required this.summary, required this.reason, required this.canAlways, this.context, this.mail});
  final String id;
  final String tool;
  final String summary;
  final String reason;
  final bool canAlways;
  /// Lo último que dijo Alfred antes de pedirlo: el porqué, como en Duet.
  final String? context;
  /// Si es un correo: lo que se puede corregir antes de permitirlo.
  final MailForm? mail;
}

class Problem {
  const Problem(this.que, this.porque, {this.stall = false});
  final String que;
  final String porque;

  /// El aviso del vigía (el motor no da señales): se va cuando el motor contesta o el turno acaba.
  final bool stall;
}

/// Algo que Alfred necesita que la persona decida; queda en el proyecto hasta que responde.
class Decision {
  const Decision(this.id, this.pregunta, this.opciones, {this.recomendada, this.porque});

  /// Lee una decisión tal como la manda el PC.
  factory Decision.fromJson(Map<String, dynamic> e) => Decision(
        e['id'] is String ? e['id'] as String : '',
        e['pregunta'] is String ? e['pregunta'] as String : '',
        (e['opciones'] is List) ? (e['opciones'] as List).whereType<String>().toList() : const <String>[],
        recomendada: e['recomendada'] is String ? e['recomendada'] as String : null,
        porque: e['porque'] is String ? e['porque'] as String : null,
      );
  final String id;
  final String pregunta;
  final List<String> opciones;

  /// La opción que recomienda Alfred y por qué.
  final String? recomendada;
  final String? porque;
}

class EngineError {
  const EngineError(this.kind, this.titulo, this.queHacer);
  final String kind;
  final String titulo;
  final String queHacer;
}

class Check {
  const Check(this.command, this.ok, this.output, {this.missing});
  final String command;
  final bool ok;
  final String output;

  /// El programa de las pruebas no está instalado en el PC: no es que fallen.
  final String? missing;
}

/// Corte pasajero (sin cuota, proveedor saturado): Alfred espera hasta [hasta] y sigue solo.
class QuotaWait {
  const QuotaWait(this.porque, this.hasta, this.intento);
  final String porque;
  final DateTime hasta;
  final int intento;
}

/// Los permisos permanentes de una carpeta y sus reglas «Nunca».
class Permit {
  const Permit(this.folder, this.rules, this.never);
  final String folder;
  final List<String> rules;
  final List<String> never;
}

class Session {
  const Session({
    this.status = Status.idle,
    this.thread = const [],
    this.approvals = const [],
    this.problems = const [],
    this.engineError,
    this.check,
    this.folder,
    this.grants = const [],
    this.permits = const [],
    this.decisions = const [],
    this.ready = 0,
    this.queued = const [],
    this.judging,
    this.copyBranch,
    this.contextPct,
    this.started = false,
    this.waiting,
  });

  final Status status;
  final List<Entry> thread;
  final List<Approval> approvals;
  final List<Problem> problems;
  final EngineError? engineError;
  final Check? check;

  /// Carpeta de la conversación actual y carpetas concedidas en el PC.
  final String? folder;
  final List<String> grants;

  /// Lo permitido siempre en cada carpeta; con carpeta vacía, lo de las conversaciones sin carpeta.
  final List<Permit> permits;

  /// Decisiones del proyecto que esperan a la persona.
  final List<Decision> decisions;

  /// Respuestas guardadas que Alfred aún no recibió (le llegan juntas).
  final int ready;

  /// Lo escrito mientras Alfred trabajaba: le llega junto al terminar el turno.
  final List<String> queued;

  /// El juez está revisando el último turno (nombre del motor que juzga).
  final String? judging;

  /// La rama de la copia separada en la que trabaja Alfred (otra conversación cambiaba la carpeta).
  final String? copyBranch;

  /// Cuánto de la memoria de la conversación ocupa ya (al terminar el último turno), en %.
  final int? contextPct;

  /// El motor ya abrió la sesión de este turno (ya no está arrancando: está pensando).
  final bool started;

  /// Alfred espera a que vuelva la cuota (o a que el proveedor se desature) y seguirá solo.
  final QuotaWait? waiting;

  Session copy({
    Status? status,
    List<Entry>? thread,
    List<Approval>? approvals,
    List<Problem>? problems,
    EngineError? engineError,
    bool clearError = false,
    Check? check,
    bool clearCheck = false,
    String? folder,
    List<String>? grants,
    List<Permit>? permits,
    List<Decision>? decisions,
    int? ready,
    List<String>? queued,
    String? judging,
    bool clearJudging = false,
    String? copyBranch,
    bool clearCopy = false,
    int? contextPct,
    bool clearContext = false,
    bool? started,
    QuotaWait? waiting,
    bool clearWaiting = false,
  }) =>
      Session(
        status: status ?? this.status,
        thread: thread ?? this.thread,
        approvals: approvals ?? this.approvals,
        problems: problems ?? this.problems,
        engineError: clearError ? null : (engineError ?? this.engineError),
        check: clearCheck ? null : (check ?? this.check),
        folder: folder ?? this.folder,
        grants: grants ?? this.grants,
        permits: permits ?? this.permits,
        decisions: decisions ?? this.decisions,
        ready: ready ?? this.ready,
        queued: queued ?? this.queued,
        judging: clearJudging ? null : (judging ?? this.judging),
        copyBranch: clearCopy ? null : (copyBranch ?? this.copyBranch),
        contextPct: clearContext ? null : (contextPct ?? this.contextPct),
        started: started ?? this.started,
        waiting: clearWaiting ? null : (waiting ?? this.waiting),
      );
}

String _s(Map<String, dynamic> e, String k) => e[k] is String ? e[k] as String : '';

/// Tras la espera, cualquier señal del motor (o el final) quita el aviso de espera.
const _endsWait = {'user', 'session', 'text', 'tool', 'approval_request', 'engine_error', 'done', 'exited'};

Session reduce(Session s, Map<String, dynamic> e) {
  final r = _reduce(s, e);
  return r.waiting != null && _endsWait.contains(e['type']) ? r.copy(clearWaiting: true) : r;
}

Session _reduce(Session s, Map<String, dynamic> e) {
  switch (e['type']) {
    case 'decision':
      final id = _s(e, 'id');
      if (s.decisions.any((d) => d.id == id)) return s;
      return s.copy(decisions: [...s.decisions, Decision.fromJson(e)]);
    case 'decision_answered':
      return s.copy(decisions: s.decisions.where((d) => d.id != e['id']).toList(), ready: e['descartada'] == true ? s.ready : s.ready + 1);
    case 'worktree':
      return s.copy(copyBranch: _s(e, 'branch'));
    case 'worktree_done':
      return s.copy(clearCopy: true);
    case 'verdict_pending':
      return s.copy(judging: _s(e, 'juez'));
    case 'verdict':
      return s.copy(clearJudging: true, thread: [...s.thread, VerdictEntry.from(e)]);
    case 'queued':
      return s.copy(queued: [...s.queued, _s(e, 'text')]);
    case 'queue_cleared':
      return s.copy(queued: const []);
    case 'user':
      return s.copy(
        status: s.approvals.isEmpty ? Status.working : Status.blocked,
        clearError: true,
        clearCheck: true,
        problems: const [], // un mensaje nuevo responde a lo que faltaba
        // y lleva las respuestas guardadas (`answersCarried`: cuántas; las dadas después siguen listas)
        ready: e['answersCarried'] is int ? (s.ready - (e['answersCarried'] as int)).clamp(0, s.ready) : 0,
        // y lo que esperaba en cola (`carried`: cuántos llevó; los que entraron después siguen esperando)
        queued: e['carried'] is int ? s.queued.skip(e['carried'] as int).toList() : const [],
        clearJudging: true,
        started: false,
        folder: e['folder'] is String ? e['folder'] as String : null,
        thread: [...s.thread, UserEntry(_s(e, 'text'), fromPhone: e['origin'] == 'movil', auto: e['origin'] == 'juez')],
      );
    case 'waiting_quota':
      final hasta = e['hasta'] is num ? DateTime.fromMillisecondsSinceEpoch((e['hasta'] as num).toInt()) : DateTime.now();
      final intento = e['intento'] is num ? (e['intento'] as num).toInt() : 1;
      return s.copy(status: Status.working, problems: s.problems.where((p) => !p.stall).toList(), waiting: QuotaWait(_s(e, 'porque'), hasta, intento));
    case 'session':
      return s.copy(started: true);
    case 'text':
      return s.copy(
        status: s.approvals.isEmpty ? Status.working : Status.blocked,
        problems: s.problems.where((p) => !p.stall).toList(),
        thread: [...s.thread, AgentEntry(_s(e, 'text'))],
      );
    case 'photos':
      final fotos = [for (final f in (e['fotos'] as List? ?? const []).whereType<Map>()) Photo.of(f.cast<String, dynamic>())];
      return fotos.isEmpty ? s : s.copy(thread: [...s.thread, PhotosEntry(fotos)]);
    case 'reminder':
      // Un recordatorio que tocó: un mensaje de Alfred en la conversación, sin cambiar el estado del turno.
      return s.copy(thread: [...s.thread, AgentEntry(_s(e, 'mensaje'))]);
    case 'compacted':
      return s.copy(clearContext: true, thread: [...s.thread, ToolEntry('Resumen', 'La conversación se llenó: Alfred la resumió para seguir con espacio')]);
    case 'tool':
      return s.copy(thread: [...s.thread, ToolEntry(_s(e, 'name'), _s(e, 'summary'))]);
    case 'denied':
      // Una regla «Nunca» de la carpeta lo rechazó sin preguntar.
      return s.copy(thread: [...s.thread, ToolEntry('Bloqueado', '${_s(e, 'reason')} (${_s(e, 'summary')})')]);
    case 'approval_request':
      // Puede llegar dos veces (en directo y al cargar el historial): una tarjeta por id.
      if (s.approvals.any((x) => x.id == e['id'])) return s;
      return s.copy(status: Status.blocked, approvals: [
        ...s.approvals,
        Approval(
          id: _s(e, 'id'),
          tool: _s(e, 'tool'),
          summary: _s(e, 'summary'),
          reason: _s(e, 'reason'),
          canAlways: e['canAlways'] == true,
          context: e['context'] is String && (e['context'] as String).isNotEmpty ? e['context'] as String : null,
          mail: e['mail'] is Map ? MailForm.fromJson((e['mail'] as Map).cast<String, dynamic>()) : null,
        ),
      ]);
    case 'approval_answered':
      final left = s.approvals.where((a) => a.id != e['id']).toList();
      return s.copy(approvals: left, status: left.isEmpty ? Status.working : Status.blocked);
    case 'problem':
      final stall = e['stall'] == true;
      return s.copy(status: stall ? s.status : Status.blocked, problems: [...s.problems, Problem(_s(e, 'que'), _s(e, 'porque'), stall: stall)]);
    case 'context':
      return e['folder'] is String ? s.copy(folder: e['folder'] as String) : s;
    case 'grants':
      final list = (e['grants'] as List?) ?? const [];
      List<String> texts(Object? l) => [for (final x in (l as List?) ?? const []) if (x is String) x];
      final general = texts(e['general']);
      return s.copy(
        grants: [for (final g in list) if (g is Map && g['folder'] is String) g['folder'] as String],
        permits: [
          for (final g in list) if (g is Map && g['folder'] is String) Permit(g['folder'] as String, texts(g['rules']), texts(g['never'])),
          if (general.isNotEmpty) Permit('', general, const []),
        ],
      );
    case 'check':
      return s.copy(check: Check(_s(e, 'command'), e['ok'] == true, _s(e, 'output'), missing: e['missing'] as String?));
    case 'engine_error':
      final err = (e['error'] as Map?)?.cast<String, dynamic>() ?? const {};
      return s.copy(status: Status.failed, engineError: EngineError(_s(err, 'kind'), _s(err, 'titulo'), _s(err, 'queHacer')));
    case 'done':
      final failed = s.engineError != null || (s.check?.ok == false && s.check?.missing == null);
      final problems = s.problems.where((p) => !p.stall).toList();
      return s.copy(
        problems: problems,
        status: failed ? Status.failed : (problems.isNotEmpty ? Status.blocked : Status.done),
        approvals: const [],
        contextPct: e['contextPct'] is num ? (e['contextPct'] as num).round() : null,
      );
    case 'exited':
      return (s.status == Status.working || s.status == Status.blocked)
          ? s.copy(status: Status.failed, engineError: const EngineError('motor', 'El proceso del agente se cerró', 'Vuelve a pedírselo; si se repite, revisa el PC.'))
          : s;
    default:
      return s;
  }
}

const _serviceNames = {'github': 'GitHub', 'gmail': 'Gmail', 'google_drive': 'Google Drive', 'outlook': 'Outlook', 'onedrive': 'OneDrive', 'supabase': 'Supabase', 'google_calendar': 'Google Calendar', 'notion': 'Notion', 'canva': 'Canva', 'vercel': 'Vercel', 'aws': 'AWS', 'hugging_face': 'Hugging Face'};

/// El nombre de una herramienta de integración para la persona: «mcp__gmail_excubia__create_draft» → «Gmail · create draft».
String toolLabel(String tool) {
  final m = RegExp(r'^mcp__(.+?)__(.+)$').firstMatch(tool);
  if (m == null) return tool;
  final id = m.group(1)!.replaceFirst(RegExp(r'^claude_ai_'), '').replaceFirst(RegExp(r'_(excubia|cambios)$'), '');
  final service = _serviceNames[id.toLowerCase()] ??
      id.split('_').where((w) => w.isNotEmpty).map((w) => w[0].toUpperCase() + w.substring(1)).join(' ');
  return '$service · ${m.group(2)!.replaceFirst(RegExp(r'^(aws___|notion-)'), '').replaceAll(RegExp(r'[_-]'), ' ')}';
}

/// El juez encontró algo grave y nadie lo está corrigiendo: el trabajo espera a la persona, no está «terminado».
bool needsReview(Session s) {
  final last = s.thread.where((e) => e is VerdictEntry || e is UserEntry).lastOrNull;
  return last is VerdictEntry && !last.error && !last.arregla && last.veredicto == 'mal';
}

/// Lo que la persona debe saber del juez antes de contestar una decisión; null si no hay reparos.
String? reviewWarning(Session s) {
  if (s.judging != null) return 'El juez aún está revisando este trabajo: conviene esperar a lo que diga.';
  final last = s.thread.where((e) => e is VerdictEntry || e is UserEntry).lastOrNull;
  if (last is UserEntry && last.auto) return 'Alfred está atendiendo algo grave que encontró el juez: míralo antes de decidir.';
  return needsReview(s) ? 'El juez encontró algo grave en este trabajo: míralo antes de decidir.' : null;
}
