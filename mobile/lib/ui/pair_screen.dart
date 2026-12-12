import 'package:flutter/material.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../core/client.dart';
import '../core/store.dart';
import 'theme.dart';

/// Emparejar: escanear el QR de la pantalla Móvil del escritorio, o escribir el código y la dirección.
class PairScreen extends StatefulWidget {
  const PairScreen({super.key, required this.onPaired});
  final void Function(Pairing) onPaired;
  @override
  State<PairScreen> createState() => _PairScreenState();
}

class _PairScreenState extends State<PairScreen> {
  final _code = TextEditingController();
  final _address = TextEditingController();
  bool _busy = false;
  String? _error;

  Future<void> _pair(List<String> addresses, String code, {String? pin}) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final pairing = await pair(addresses: addresses, code: code, expectedPin: pin);
      await PairingStore().save(pairing);
      widget.onPaired(pairing);
    } on Object catch (e) {
      setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _scan() async {
    final uri = await Navigator.of(context).push<String>(MaterialPageRoute(builder: (_) => const _Scanner()));
    if (uri == null) return;
    final offer = Offer.parse(uri);
    if (offer == null || offer.addresses.isEmpty) {
      setState(() => _error = 'Ese QR no es de Excubia o no lleva la dirección del PC.');
      return;
    }
    await _pair(offer.addresses, offer.code, pin: offer.pin);
  }

  void _typed() {
    final raw = _address.text.trim();
    final address = raw.contains(':') ? raw : '$raw:8543';
    _pair([address], _code.text);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        body: SafeArea(
          child: ListView(
            padding: const EdgeInsets.all(24),
            children: [
              const SizedBox(height: 24),
              const Center(child: AlfredFace(face: 'neutral', size: 132)),
              const SizedBox(height: 20),
              const Text('HOLA, SOY ALFRED', textAlign: TextAlign.center, style: TextStyle(fontSize: 24, fontWeight: FontWeight.w900, color: Noche.text)),
              const SizedBox(height: 8),
              const Text(
                'En el PC, abre Excubia → Móvil → «Emparejar un móvil» y escanea el código.',
                textAlign: TextAlign.center,
                style: TextStyle(color: Noche.muted),
              ),
              const SizedBox(height: 28),
              Center(
                child: GestureDetector(
                  onTap: _busy ? null : _scan,
                  child: Slab(
                    padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 14),
                    child: Text(_busy ? 'EMPAREJANDO…' : 'ESCANEAR QR', style: comicTitle.copyWith(fontSize: 16, color: Noche.onAccent)),
                  ),
                ),
              ),
              if (_error != null) ...[
                const SizedBox(height: 20),
                Container(
                  padding: const EdgeInsets.all(12),
                  decoration: const BoxDecoration(color: Noche.surface, border: Border(left: BorderSide(color: Noche.blocked, width: 4))),
                  child: Text(_error!),
                ),
              ],
              const SizedBox(height: 36),
              const Text('O escríbelo', style: TextStyle(color: Noche.muted)),
              TextField(key: const Key('codigo'), controller: _code, decoration: const InputDecoration(labelText: 'Código (8 letras)')),
              TextField(key: const Key('direccion'), controller: _address, decoration: const InputDecoration(labelText: 'Dirección del PC (p. ej. 192.168.1.20)')),
              const SizedBox(height: 12),
              Align(alignment: Alignment.centerLeft, child: TextButton(onPressed: _busy ? null : _typed, child: const Text('Emparejar'))),
            ],
          ),
        ),
      );
}

class _Scanner extends StatelessWidget {
  const _Scanner();
  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('Escanea el QR del PC')),
        body: MobileScanner(
          onDetect: (capture) {
            final value = capture.barcodes.firstOrNull?.rawValue;
            if (value != null && value.startsWith('excubia://pair?')) Navigator.of(context).pop(value);
          },
        ),
      );
}
