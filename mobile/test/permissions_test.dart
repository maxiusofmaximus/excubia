import 'package:excubia_movil/core/session.dart';
import 'package:excubia_movil/ui/permissions_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('se ven los permisos permanentes y se pueden retirar', (t) async {
    final s = reduce(const Session(), {
      'type': 'grants',
      'grants': [{'folder': r'D:\a', 'rules': ['Bash:push'], 'never': ['.env']}, {'folder': r'D:\b', 'rules': []}],
      'general': ['tool:mcp__gmail_excubia__create_draft'],
    });
    expect(s.grants, [r'D:\a', r'D:\b'], reason: 'las conversaciones sin carpeta no son una carpeta');
    final removed = <(String, String)>[];
    await t.pumpWidget(MaterialApp(home: Scaffold(body: PermissionsList(permits: s.permits, onRemove: (f, r) => removed.add((f, r))))));
    expect(find.text('subir cambios (git push)'), findsOneWidget);
    expect(find.text('gmail excubia: create draft'), findsOneWidget);
    expect(find.text('Nunca: .env'), findsOneWidget);
    expect(find.text('Sin permisos permanentes'), findsOneWidget);
    await t.tap(find.text('Retirar').at(0));
    await t.tap(find.text('Retirar').at(1));
    expect(removed, [(r'D:\a', 'Bash:push'), ('', 'tool:mcp__gmail_excubia__create_draft')]);
  });
}
