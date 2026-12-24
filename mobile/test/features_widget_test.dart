import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:trustfarm_mobile/core/api.dart';
import 'package:trustfarm_mobile/core/app_scope.dart';
import 'package:trustfarm_mobile/core/app_state.dart';
import 'package:trustfarm_mobile/core/design.dart';
import 'package:trustfarm_mobile/core/models.dart';
import 'package:trustfarm_mobile/core/theme.dart';
import 'package:trustfarm_mobile/screens/agro_screen.dart';
import 'package:trustfarm_mobile/screens/chat_screen.dart';
import 'package:trustfarm_mobile/screens/profile_screen.dart';

http.Response _loginOk() => http.Response(
      jsonEncode({
        'token': 'access-token',
        'refresh_token': 'refresh-token',
        'user': {
          'id': 1,
          'email': 'owner@farm.lk',
          'name': 'Farm Owner',
          'membership_role': 'owner',
        },
      }),
      200,
    );

Future<TrustFarmApi> _signedInApi(MockClient client) async {
  final api = TrustFarmApi(baseUrl: 'http://test', client: client);
  await api.login('owner@farm.lk', 'Strong-Password-1!');
  return api;
}

Future<void> _pumpScreen(
  WidgetTester tester, {
  required AppController controller,
  required Widget screen,
  bool light = false,
  Size size = const Size(1024, 1500),
}) async {
  TfColors.applyTheme(light: light);
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    AppScope(
      controller: controller,
      child: MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: buildTrustFarmTheme(light: light),
        home: Scaffold(body: screen),
      ),
    ),
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 120));
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    FlutterSecureStorage.setMockInitialValues({});
    TfColors.applyTheme(light: false);
  });

  testWidgets('mobile chat lists conversations, loads history and sends a message',
      (tester) async {
    var messages = <Map<String, dynamic>>[
      {
        'id': 10,
        'conversation_id': 5,
        'sender_user_id': 2,
        'sender_name': 'Kamala',
        'body': 'Valve 2 is clear',
        'created_at': '2026-12-24T09:30:00Z',
      }
    ];
    var postCount = 0;
    final client = MockClient((request) async {
      final path = request.url.path;
      if (path == '/auth/login') return _loginOk();
      if (path == '/conversations/5/messages' && request.method == 'GET') {
        return http.Response(jsonEncode(messages), 200);
      }
      if (path == '/conversations/5/messages' && request.method == 'POST') {
        postCount++;
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        final sent = {
          'id': 11,
          'conversation_id': 5,
          'sender_user_id': 1,
          'sender_name': 'Farm Owner',
          'body': body['body'],
          'created_at': '2026-12-24T09:31:00Z',
        };
        messages = [...messages, sent];
        return http.Response(jsonEncode(sent), 201);
      }
      if (path == '/conversations/5/read') {
        return http.Response('{"ok":true}', 200);
      }
      if (path == '/conversations') {
        return http.Response(
            jsonEncode([
              {
                'id': 5,
                'type': 'direct',
                'name': 'Field owner',
                'unread_count': 1,
                'last_message': {'body': 'Valve 2 is clear'},
              }
            ]),
            200);
      }
      return http.Response('{"detail":"not found"}', 404);
    });
    final api = await _signedInApi(client);
    final controller = AppController(api: api)
      ..phase = SessionPhase.signedIn
      ..user = const UserProfile(
          id: 1, email: 'owner@farm.lk', name: 'Farm Owner', role: 'owner')
      ..chatLoaded = true
      ..conversations = [
        ChatConversation.fromJson({
          'id': 5,
          'type': 'direct',
          'name': 'Field owner',
          'unread_count': 1,
        })
      ]
      ..selectedConversationId = 5;
    addTearDown(controller.dispose);

    await _pumpScreen(tester,
        controller: controller, screen: const ChatScreen(), light: true);
    await tester.pump(const Duration(milliseconds: 120));
    await tester.pump(const Duration(milliseconds: 120));

    expect(find.text('Field owner'), findsWidgets);
    expect(find.text('Valve 2 is clear'), findsOneWidget);
    expect(TfColors.isLight, isTrue);

    await tester.enterText(find.byType(TextField).last, 'On my way');
    await tester.tap(find.byIcon(Icons.send_rounded));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump(const Duration(milliseconds: 200));

    expect(postCount, 1);
    expect(find.text('On my way'), findsOneWidget);
    final field = tester.widget<TextField>(find.byType(TextField).last);
    expect(field.controller!.text, isEmpty);
  });

  testWidgets('mobile AGRO thread sends and shows fallback reply with advisory notice',
      (tester) async {
    final messages = <Map<String, dynamic>>[];
    final client = MockClient((request) async {
      final path = request.url.path;
      if (path == '/auth/login') return _loginOk();
      if (path == '/assistant/threads/7/messages' &&
          request.method == 'GET') {
        return http.Response(jsonEncode(messages), 200);
      }
      if (path == '/assistant/threads/7/messages' &&
          request.method == 'POST') {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        final userMsg = {
          'id': 1,
          'role': 'user',
          'content': body['content'],
          'created_at': '2026-12-24T10:00:00Z',
        };
        final reply = {
          'id': 2,
          'role': 'assistant',
          'content': 'Check soil trust before irrigating.',
          'citations': [
            {'label': 'Zone 1 status'}
          ],
          'provider_meta': {'provider': 'deterministic', 'degraded': true},
          'created_at': '2026-12-24T10:00:01Z',
        };
        messages
          ..add(userMsg)
          ..add(reply);
        return http.Response(jsonEncode({'assistant_message': reply}), 201);
      }
      return http.Response('{"detail":"not found"}', 404);
    });
    final api = await _signedInApi(client);
    final controller = AppController(api: api)
      ..phase = SessionPhase.signedIn
      ..assistantLoaded = true
      ..assistantThreads = [
        AssistantThread.fromJson({'id': 7, 'title': 'Soil check'})
      ]
      ..selectedAssistantThreadId = 7;
    addTearDown(controller.dispose);

    await _pumpScreen(tester,
        controller: controller, screen: const AgroScreen(), light: true);
    await tester.pump(const Duration(milliseconds: 120));

    expect(find.text('Soil check'), findsWidgets);
    expect(find.textContaining('advisory-only'), findsOneWidget);

    await tester.enterText(
        find.byType(TextField).last, 'Should I irrigate now?');
    await tester.tap(find.byIcon(Icons.send_rounded));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump(const Duration(milliseconds: 200));

    expect(find.text('Should I irrigate now?'), findsOneWidget);
    expect(find.text('Check soil trust before irrigating.'), findsOneWidget);
    expect(find.text('FALLBACK'), findsOneWidget);
    expect(find.textContaining('Deterministic fallback'), findsOneWidget);
  });

  testWidgets('profile switches Dark/Light/System theme and EN/Sinhala language',
      (tester) async {
    final client = MockClient((request) async {
      if (request.url.path == '/auth/login') return _loginOk();
      return http.Response('{"detail":"not found"}', 404);
    });
    final api = await _signedInApi(client);
    final controller = AppController(api: api)
      ..phase = SessionPhase.signedIn
      ..user = const UserProfile(
          id: 1, email: 'owner@farm.lk', name: 'Farm Owner', role: 'owner');
    addTearDown(controller.dispose);

    await _pumpScreen(tester,
        controller: controller,
        screen: const ProfileScreen(),
        light: true,
        size: const Size(1100, 2600));
    await tester.pump(const Duration(milliseconds: 120));

    expect(find.text('Appearance'), findsOneWidget);
    expect(find.text('Language'), findsOneWidget);
    expect(find.text('Dark'), findsOneWidget);
    expect(find.text('Light'), findsOneWidget);
    expect(find.text('System'), findsOneWidget);
    expect(find.text('සිංහල'), findsOneWidget);

    await tester.tap(find.text('Light'));
    await tester.pump();
    expect(controller.themeMode, 'light');
    await tester.tap(find.text('Dark'));
    await tester.pump();
    expect(controller.themeMode, 'dark');
    await tester.tap(find.text('System'));
    await tester.pump();
    expect(controller.themeMode, 'system');
    await tester.tap(find.text('සිංහල'));
    await tester.pump();
    expect(controller.language, 'si');
    expect(controller.t('Overview', 'සමස්ත දසුන'), 'සමස්ත දසුන');

    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString('tf:themeMode'), 'system');
    expect(prefs.getString('tf:language'), 'si');
  });
}
