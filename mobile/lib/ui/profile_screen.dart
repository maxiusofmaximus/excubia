import 'package:flutter/material.dart';

import '../core/controller.dart';
import 'theme.dart';

const _fields = [
  ('pais', 'País', 'Colombia'),
  ('ciudad', 'Ciudad', 'Medellín'),
  ('moneda', 'Moneda', 'COP (pesos colombianos)'),
  ('idioma', 'Idioma', 'español'),
];

/// «Sobre ti»: lo que Alfred tiene en cuenta en cada conversación (moneda, idioma…). Es el mismo que en el PC.
class ProfileScreen extends StatefulWidget {
  const ProfileScreen({super.key, required this.conversation});
  final Conversation conversation;
  @override
  State<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends State<ProfileScreen> {
  final _ctl = {for (final f in [..._fields.map((f) => f.$1), 'notas']) f: TextEditingController()};
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    widget.conversation.profile().then((p) {
      if (!mounted) return;
      for (final e in (p ?? const <String, String>{}).entries) {
        _ctl[e.key]?.text = e.value;
      }
      setState(() => _loading = false);
    });
  }

  @override
  void dispose() {
    for (final c in _ctl.values) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _save() async {
    final saved = await widget.conversation.profile({for (final e in _ctl.entries) e.key: e.value.text});
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(saved == null ? 'No se pudo guardar: ¿está conectado el PC?' : 'Guardado. Alfred lo tendrá en cuenta desde el próximo mensaje.')));
    if (saved != null) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Sobre ti')),
        body: _loading
            ? const Center(child: CircularProgressIndicator())
            : ListView(padding: const EdgeInsets.all(16), children: [
                const Text('Alfred lo tiene en cuenta en cada conversación: por ejemplo, precios en tu moneda.', style: TextStyle(color: Noche.muted)),
                const SizedBox(height: 12),
                for (final (id, label, hint) in _fields)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: TextField(key: Key('perfil-$id'), controller: _ctl[id], decoration: InputDecoration(labelText: label, hintText: hint)),
                  ),
                TextField(
                  key: const Key('perfil-notas'),
                  controller: _ctl['notas'],
                  minLines: 2,
                  maxLines: 5,
                  decoration: const InputDecoration(labelText: 'Notas', hintText: 'Por ejemplo: trabajo con Supabase y Vercel; prefiero respuestas cortas.'),
                ),
                const SizedBox(height: 16),
                FilledButton(key: const Key('guardar-perfil'), onPressed: _save, child: const Text('Guardar')),
              ]),
      );
}
