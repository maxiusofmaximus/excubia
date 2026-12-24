import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../core/session.dart';
import 'chat_screen.dart' show openLink;
import 'theme.dart';

String photoNote(Photo p) => p.referencia ? 'De referencia, mismo modelo' : 'Foto de la fuente';

/// Las fotos de lo que Alfred compara, en una fila que se desliza. Al tocar una, se ve grande.
class PhotoStrip extends StatelessWidget {
  const PhotoStrip(this.fotos, {super.key, required this.load});
  final List<Photo> fotos;
  final Future<Uint8List> Function(String file) load;

  @override
  Widget build(BuildContext context) => SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          for (final p in fotos) Padding(padding: const EdgeInsets.only(right: 10), child: _card(context, p)),
        ]),
      );

  Widget _card(BuildContext context, Photo p) => Container(
        width: 210,
        decoration: BoxDecoration(border: Border.all(color: Noche.muted)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          GestureDetector(
            onTap: () => showDialog<void>(context: context, builder: (_) => _Large(p, load)),
            child: SizedBox(width: 210, height: 150, child: _Picture(p, load)),
          ),
          Padding(
            padding: const EdgeInsets.all(8),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(p.titulo, style: const TextStyle(fontWeight: FontWeight.w700)),
              Text(photoNote(p), style: const TextStyle(fontSize: 12, color: Noche.muted)),
              _source(context, p),
            ]),
          ),
        ]),
      );
}

Widget _source(BuildContext context, Photo p) => InkWell(
      onTap: () => openLink(context, p.enlace),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Text(p.fuente, style: const TextStyle(fontSize: 12, decoration: TextDecoration.underline)),
      ),
    );

class _Picture extends StatefulWidget {
  const _Picture(this.p, this.load);
  final Photo p;
  final Future<Uint8List> Function(String file) load;

  @override
  State<_Picture> createState() => _PictureState();
}

class _PictureState extends State<_Picture> {
  late final Future<Uint8List> _bytes = widget.load(widget.p.archivo);

  static const _missing = Center(child: Text('No se pudo traer la foto', style: TextStyle(fontSize: 12, color: Noche.muted)));

  @override
  Widget build(BuildContext context) => FutureBuilder<Uint8List>(
        future: _bytes,
        builder: (_, s) => s.hasError
            ? _missing
            : s.data == null
                ? const Center(child: Text('Cargando…', style: TextStyle(fontSize: 12, color: Noche.muted)))
                : Image.memory(s.data!, fit: BoxFit.contain, semanticLabel: widget.p.titulo, errorBuilder: (_, _, _) => _missing),
      );
}

class _Large extends StatelessWidget {
  const _Large(this.p, this.load);
  final Photo p;
  final Future<Uint8List> Function(String file) load;

  @override
  Widget build(BuildContext context) => Dialog.fullscreen(
        child: SafeArea(
          child: Column(children: [
            Expanded(child: InteractiveViewer(maxScale: 5, child: Center(child: _Picture(p, load)))),
            Padding(
              padding: const EdgeInsets.all(12),
              child: Column(children: [
                Text(p.titulo, style: const TextStyle(fontWeight: FontWeight.w700)),
                Text(photoNote(p), style: const TextStyle(fontSize: 12, color: Noche.muted)),
                _source(context, p),
                TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cerrar')),
              ]),
            ),
          ]),
        ),
      );
}
