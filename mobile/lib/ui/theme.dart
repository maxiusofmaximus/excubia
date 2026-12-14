import 'package:flutter/material.dart';

/// Paleta Noche (design/tokens.json). TODO: generarla desde tokens.json como el CSS del escritorio.
class Noche {
  static const bg = Color(0xFF0B1426);
  static const surface = Color(0xFF101B33);
  static const raised = Color(0xFF17274A);
  static const line = Color(0xFF1F2E50);
  static const text = Color(0xFFEFE6D2);
  static const muted = Color(0xFF9AA5BD);
  static const accent = Color(0xFFF2A93B);
  static const onAccent = Color(0xFF1A1204);
  static const blocked = Color(0xFFFF7A62);
  static const working = Color(0xFF8FB4E8);
  static const done = Color(0xFF6FCF97);
  static const hard = Color(0x8C000000);
  static const pale = text;
  static const onPale = bg;
}

/// Títulos de cómic: la letra del sistema en su grosor máximo (Dela Gothic One pendiente en TTF).
const comicTitle = TextStyle(fontWeight: FontWeight.w900, letterSpacing: 0.6, height: 1.1);

ThemeData excubiaTheme() => ThemeData(
      useMaterial3: true,
      brightness: Brightness.dark,
      scaffoldBackgroundColor: Noche.bg,
      colorScheme: const ColorScheme.dark(
        primary: Noche.accent,
        onPrimary: Noche.onAccent,
        surface: Noche.surface,
        onSurface: Noche.text,
        error: Noche.blocked,
      ),
      textTheme: const TextTheme(bodyMedium: TextStyle(color: Noche.text, fontSize: 15, height: 1.45)),
    );

/// Losa inclinada con sombra dura: la inclinación va en el fondo, el contenido queda recto.
class Slab extends StatelessWidget {
  const Slab({super.key, required this.child, this.color = Noche.accent, this.padding = const EdgeInsets.symmetric(horizontal: 18, vertical: 10)});
  final Widget child;
  final Color color;
  final EdgeInsets padding;

  @override
  Widget build(BuildContext context) => CustomPaint(
        painter: _SlabPainter(color),
        child: Padding(padding: padding, child: child),
      );
}

class _SlabPainter extends CustomPainter {
  _SlabPainter(this.color);
  final Color color;
  static const skew = 0.14; // tan(8°)

  Path _shape(Size s) {
    final d = s.height * skew / 2;
    return Path()
      ..moveTo(d + 4, 0)
      ..lineTo(s.width + d - 4, 0)
      ..lineTo(s.width - d - 4, s.height)
      ..lineTo(-d + 4, s.height)
      ..close();
  }

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawPath(_shape(size).shift(const Offset(5, 5)), Paint()..color = Noche.hard);
    canvas.drawPath(_shape(size), Paint()..color = color);
  }

  @override
  bool shouldRepaint(_SlabPainter old) => old.color != color;
}

/// Etiqueta del autor encima de la burbuja (ALFRED, TÚ).
class AuthorTag extends StatelessWidget {
  const AuthorTag(this.label, {super.key, this.color = Noche.pale, this.ink = Noche.onPale});
  final String label;
  final Color color;
  final Color ink;
  @override
  Widget build(BuildContext context) => Slab(
        color: color,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 3),
        child: Text(label.toUpperCase(), style: comicTitle.copyWith(fontSize: 10.5, color: ink, letterSpacing: 1.2)),
      );
}

/// Burbuja con esquinas cortadas y sombra dura.
class Bubble extends StatelessWidget {
  const Bubble({super.key, required this.child, this.color = Noche.surface, this.mirror = false});
  final Widget child;
  final Color color;
  final bool mirror;
  @override
  Widget build(BuildContext context) => CustomPaint(
        painter: _BubblePainter(color, mirror),
        child: Padding(padding: const EdgeInsets.fromLTRB(16, 12, 18, 12), child: child),
      );
}

class _BubblePainter extends CustomPainter {
  _BubblePainter(this.color, this.mirror);
  final Color color;
  final bool mirror;

  // Esquinas en píxeles fijos: con porcentajes, una burbuja larga se comía el texto de los bordes.
  Path _shape(Size s) => mirror
      ? (Path()
        ..moveTo(8, 5)
        ..lineTo(s.width, 0)
        ..lineTo(s.width - 6, s.height - 5)
        ..lineTo(0, s.height)
        ..close())
      : (Path()
        ..moveTo(0, 0)
        ..lineTo(s.width, 6)
        ..lineTo(s.width - 8, s.height)
        ..lineTo(6, s.height - 5)
        ..close());

  @override
  void paint(Canvas canvas, Size size) {
    canvas.drawPath(_shape(size).shift(Offset(mirror ? 5 : -5, 5)), Paint()..color = Noche.hard);
    canvas.drawPath(_shape(size), Paint()..color = color);
  }

  @override
  bool shouldRepaint(_BubblePainter old) => old.color != color || old.mirror != mirror;
}

/// Retrato de Alfred según lo que esté haciendo, con marco crema.
class AlfredFace extends StatelessWidget {
  const AlfredFace({super.key, required this.face, this.size = 40});
  final String face; // neutral, working, thinking, done, error
  final double size;
  @override
  Widget build(BuildContext context) => Container(
        width: size,
        height: size,
        padding: const EdgeInsets.all(3),
        decoration: const BoxDecoration(color: Noche.pale, boxShadow: [BoxShadow(color: Noche.hard, offset: Offset(3, 3))]),
        child: Image.asset(
          size > 100 ? 'assets/alfred/alfred-neutral-384.webp' : 'assets/alfred/alfred-$face-128.webp',
          fit: BoxFit.cover,
        ),
      );
}
