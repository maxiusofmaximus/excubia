import 'package:excubia_movil/core/mail.dart';
import 'package:excubia_movil/core/session.dart';
import 'package:excubia_movil/ui/mail_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final mail = MailForm.fromJson({
    'cuenta': 'gmail',
    'cuentas': [{'id': 'gmail', 'nombre': 'Gmail'}, {'id': 'outlook', 'nombre': 'Outlook'}],
    'campos': ['to', 'subject', 'body', 'cuando'],
    'valores': {'to': 'a@x.com', 'subject': 'Hola', 'body': 'Texto', 'cuando': '2030-12-24 06:00'},
    'borrador': false,
  });

  test('sin tocar nada no hay cambios, y una dirección rota no se envía', () {
    expect(mail.changes(mail.start()), isNull);
    expect(mail.changes({...mail.start(), 'cuenta': 'outlook', 'cuando': ''}), {'cuenta': 'outlook', 'cuando': ''});
    expect(mail.problem({...mail.start(), 'to': 'ana@'}), contains('ana@'));
    expect(mail.problem(mail.start(), now: DateTime(2031)), contains('pasó'));
  });

  testWidgets('se corrige el asunto y se manda solo eso', (t) async {
    Map<String, String>? sent;
    await t.pumpWidget(MaterialApp(
        home: Scaffold(
            body: SingleChildScrollView(
                child: MailCard(
                    approval: const Approval(id: 'a', tool: 'mcp__outlook__send_message', summary: '', reason: 'r', canAlways: false),
                    mail: mail,
                    onAnswer: ({required allow, always = false, edit}) async => sent = edit)))));
    expect(find.text('Programar'), findsOneWidget);
    await t.tap(find.byKey(const Key('editar-a')));
    await t.pump();
    await t.enterText(find.byKey(const Key('subject-a')), 'Otro');
    await t.pump();
    await t.ensureVisible(find.byKey(const Key('permitir-a')));
    await t.tap(find.byKey(const Key('permitir-a')));
    await t.pump();
    expect(sent, {'subject': 'Otro'});
  });
}
