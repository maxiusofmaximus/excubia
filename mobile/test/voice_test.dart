import 'dart:typed_data';

import 'package:excubia_movil/core/voice.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('el WAV del dictado es PCM 16 bits mono a 16 kHz, como en el PC', () {
    final wav = wavFromPcm16([1, 0, 0xFF, 0x7F]);
    final v = wav.buffer.asByteData();
    expect(String.fromCharCodes(wav.sublist(0, 4)), 'RIFF');
    expect(String.fromCharCodes(wav.sublist(8, 12)), 'WAVE');
    expect(v.getUint16(22, Endian.little), 1);
    expect(v.getUint32(24, Endian.little), 16000);
    expect(v.getUint16(34, Endian.little), 16);
    expect(v.getUint32(40, Endian.little), 4);
    expect(wav.sublist(44), [1, 0, 0xFF, 0x7F]);
  });
}
