import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Lo que el móvil guarda tras emparejar. La clave privada no sale nunca del teléfono
/// (almacenamiento cifrado con una clave del Keystore de Android).
class Pairing {
  const Pairing({
    required this.addresses,
    required this.pin,
    required this.deviceId,
    required this.privateKey,
    this.recoveryCode = '',
  });

  /// Direcciones del PC (LAN y Tailscale), la última que respondió primero.
  final List<String> addresses;

  /// Huella del certificado del PC: es quien debe responder, venga de la dirección que venga.
  final String pin;
  final String deviceId;
  final String privateKey;
  final String recoveryCode;

  Pairing preferring(String address) => Pairing(
        addresses: [address, ...addresses.where((a) => a != address)],
        pin: pin,
        deviceId: deviceId,
        privateKey: privateKey,
        recoveryCode: recoveryCode,
      );

  Map<String, Object> toJson() => {
        'addresses': addresses,
        'pin': pin,
        'deviceId': deviceId,
        'privateKey': privateKey,
        'recoveryCode': recoveryCode,
      };

  static Pairing? fromJson(Map<String, dynamic> j) {
    final addresses = (j['addresses'] as List?)?.cast<String>() ?? const [];
    final pin = j['pin'] as String? ?? '';
    final deviceId = j['deviceId'] as String? ?? '';
    final privateKey = j['privateKey'] as String? ?? '';
    if (addresses.isEmpty || pin.isEmpty || deviceId.isEmpty || privateKey.isEmpty) return null;
    return Pairing(
      addresses: addresses,
      pin: pin,
      deviceId: deviceId,
      privateKey: privateKey,
      recoveryCode: j['recoveryCode'] as String? ?? '',
    );
  }
}

abstract interface class KeyValue {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
  Future<void> delete(String key);
}

class SecureKeyValue implements KeyValue {
  const SecureKeyValue();
  static const _storage = FlutterSecureStorage();
  @override
  Future<String?> read(String key) => _storage.read(key: key);
  @override
  Future<void> write(String key, String value) => _storage.write(key: key, value: value);
  @override
  Future<void> delete(String key) => _storage.delete(key: key);
}

class PairingStore {
  PairingStore([this._kv = const SecureKeyValue()]);
  final KeyValue _kv;
  static const _key = 'excubia_pairing_v1';

  Future<Pairing?> load() async {
    final raw = await _kv.read(_key);
    if (raw == null) return null;
    try {
      return Pairing.fromJson(jsonDecode(raw) as Map<String, dynamic>);
    } on FormatException {
      return null;
    }
  }

  Future<void> save(Pairing p) => _kv.write(_key, jsonEncode(p.toJson()));
  Future<void> clear() => _kv.delete(_key);
}
