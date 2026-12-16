import 'package:excubia_movil/core/attachments.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('el bloque de adjuntos es el mismo que en el PC y se separa para pintar fichas', () {
    final text = withAttachments('Mira la factura', [r'C:\x\adjuntos\1a\factura.pdf', r'C:\x\adjuntos\1b\foto.jpg']);
    expect(text, contains(blockHead));
    final (:body, :files) = parseAttachments(text);
    expect(body, 'Mira la factura');
    expect(files.map((f) => f.name), ['factura.pdf', 'foto.jpg']);
  });

  test('sin bloque, o con un bloque que no es lista, el texto queda igual', () {
    expect(withAttachments('hola', []), 'hola');
    expect(parseAttachments('hola').files, isEmpty);
    expect(parseAttachments('a\n\n$blockHead\nno es lista').files, isEmpty);
    expect(humanSize(2048), '2 KB');
  });
}
