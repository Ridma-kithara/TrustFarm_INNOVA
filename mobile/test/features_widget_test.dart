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
import 'package:trustfarm_mobile/screens/field_ops_screen.dart';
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

  testWidgets('field operations shows inbox, tasks and work orders with real actions',
      (tester) async {
    var notifications = <Map<String, dynamic>>[
      {
        'id': 4,
        'type': 'task.assigned',
        'severity': 'warning',
        'title': 'Inspect north valve',
        'body': 'Zone 2 pressure dropped',
        'read_at': null,
        'created_at': '2026-12-24T09:00:00Z',
      }
    ];
    var tasks = <Map<String, dynamic>>[
      {
        'id': 1,
        'farm_id': 1,
        'farm_name': 'Green Farm',
        'title': 'Check valve',
        'status': 'in_progress',
        'priority': 'high',
      }
    ];
    var orders = <Map<String, dynamic>>[
      {
        'id': 3,
        'farm_id': 1,
        'farm_name': 'Green Farm',
        'type': 'repair',
        'status': 'open',
        'notes': 'Leaking connector',
      }
    ];
    var bulkRead = 0;
    var patchedTask = 0;
    final client = MockClient((request) async {
      final path = request.url.path;
      final method = request.method;
      if (path == '/auth/login') return _loginOk();
      if (path == '/notifications' && method == 'GET') {
        return http.Response(
            jsonEncode({
              'items': notifications,
              'unread':
                  notifications.where((n) => n['read_at'] == null).length,
            }),
            200);
      }
      if (path == '/notifications/read-all') {
        bulkRead++;
        for (final n in notifications) {
          n['read_at'] = '2026-12-24T09:05:00Z';
        }
        return http.Response('{"ok":true}', 200);
      }
      if (path == '/tasks' && method == 'GET') {
        return http.Response(jsonEncode(tasks), 200);
      }
      if (path == '/tasks/1' && method == 'PATCH') {
        patchedTask++;
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        tasks = tasks
            .map((t) => t['id'] == 1 ? {...t, 'status': body['status']} : t)
            .toList();
        return http.Response(jsonEncode(tasks.single), 200);
      }
      if (path == '/work-orders' && method == 'GET') {
        return http.Response(jsonEncode(orders), 200);
      }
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
        screen: const FieldOpsScreen(),
        light: true,
        size: const Size(1000, 1600));
    await tester.pump(const Duration(milliseconds: 80));
    await tester.pump(const Duration(milliseconds: 80));

    expect(find.text('Field operations'), findsOneWidget);
    expect(find.text('Inbox (1)'), findsOneWidget);
    expect(find.text('Inspect north valve'), findsOneWidget);
    expect(find.text('Zone 2 pressure dropped'), findsOneWidget);

    await tester.tap(find.text('Mark all read'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 60));
    expect(bulkRead, 1);
    expect(find.text('Inbox'), findsWidgets);
    expect(find.text('Mark all read'), findsNothing);

    await tester.tap(find.text('Tasks (1)'));
    await tester.pump();
    expect(find.text('Check valve'), findsOneWidget);
    await tester.tap(find.text('Complete'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 80));
    expect(patchedTask, 1);
    expect(find.text('DONE'), findsOneWidget);

    await tester.tap(find.text('Work orders (1)'));
    await tester.pump();
    expect(find.text('REPAIR · #3'), findsOneWidget);
    expect(find.text('Leaking connector'), findsOneWidget);
  });

  testWidgets('profile push card shows provider truth and saves/revokes',
      (tester) async {
    var prefs = <String, dynamic>{
      'alert_severity_min': 'warning',
      'quiet_hours': <String, dynamic>{'enabled': false},
      'email_enabled': false,
      'push_enabled': true,
      'sms_enabled': false,
      'categories': <String, dynamic>{'alerts': true},
      'timezone': 'Asia/Colombo',
    };
    var devices = <Map<String, dynamic>>[
      {
        'id': 5,
        'platform': 'android',
        'device_name': 'Field phone',
        'enabled': true,
        'revoked': false,
        'failure_count': 1,
        'last_seen_at': '2026-12-24T09:00:00Z',
      }
    ];
    var putPrefs = 0;
    var revoked = 0;
    final client = MockClient((request) async {
      final path = request.url.path;
      final method = request.method;
      if (path == '/auth/login') return _loginOk();
      if (path == '/notifications/preferences' && method == 'GET') {
        return http.Response(jsonEncode(prefs), 200);
      }
      if (path == '/notifications/preferences' && method == 'PUT') {
        putPrefs++;
        prefs = jsonDecode(request.body) as Map<String, dynamic>;
        return http.Response(jsonEncode(prefs), 200);
      }
      if (path == '/push/config') {
        return http.Response(
            jsonEncode({
              'web_push': {'enabled': false, 'vapid_public_key': null},
              'platforms': {
                'web': {'provider': 'webpush', 'configured': false},
                'android': {'provider': 'fcm', 'configured': true},
                'ios': {'provider': 'apns', 'configured': false},
              },
              'push_enabled': true,
              'categories': ['alerts', 'tasks', 'work_orders', 'chat', 'system'],
              'worker_running': true,
            }),
            200);
      }
      if (path == '/push/devices' && method == 'GET') {
        return http.Response(jsonEncode({'items': devices}), 200);
      }
      if (path == '/push/devices/5' && method == 'DELETE') {
        revoked++;
        devices = devices
            .map((d) => d['id'] == 5
                ? {...d, 'enabled': false, 'revoked': true}
                : d)
            .toList();
        return http.Response('{"ok":true}', 200);
      }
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
        size: const Size(1100, 3200));
    await tester.pump(const Duration(milliseconds: 80));
    await tester.pump(const Duration(milliseconds: 80));

    expect(find.text('Alerts, push & devices'), findsOneWidget);
    expect(find.text('Web Push: not configured'), findsOneWidget);
    expect(find.text('FCM: configured'), findsOneWidget);
    expect(find.text('APNs: not configured'), findsOneWidget);
    expect(find.text('Worker: configured'), findsOneWidget);
    expect(find.textContaining('Field phone'), findsOneWidget);
    expect(find.text('Registered devices (1)'), findsOneWidget);

    final emailRow = find
        .ancestor(
            of: find.text('Email notifications'), matching: find.byType(Row))
        .first;
    await tester.tap(find.descendant(of: emailRow, matching: find.byType(Switch)));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 80));
    expect(putPrefs, 1);
    expect(prefs['email_enabled'], isTrue);

    await tester.tap(find.byTooltip('Revoke device'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 80));
    expect(revoked, 1);
    expect(find.text('Registered devices (0)'), findsOneWidget);
    expect(find.textContaining('Revoked'), findsOneWidget);
  });


  testWidgets('chat supports reactions, edit and reply through real actions',
      (tester) async {
    final messages = <Map<String, dynamic>>[
      {
        'id': 9,
        'conversation_id': 6,
        'sender_user_id': 1,
        'sender_name': 'Farm Owner',
        'body': 'Original note',
        'created_at': '2026-12-24T09:30:00Z',
        'reactions': <Map<String, dynamic>>[],
      },
      {
        'id': 10,
        'conversation_id': 6,
        'sender_user_id': 2,
        'sender_name': 'Kamala',
        'body': 'Leaf photo',
        'created_at': '2026-12-24T09:31:00Z',
        'attachments': [
          {
            'id': 1,
            'filename': 'leaf.jpg',
            'mime': 'image/jpeg',
            'kind': 'image',
            'scan_status': 'clean',
            'scan_engine': 'clamav',
          }
        ],
        'reactions': [
          {'emoji': '👍', 'count': 2, 'mine': false}
        ],
      },
    ];
    var reactionPosts = 0;
    var editPatches = 0;
    var replyPosts = 0;
    final conversation = {
      'id': 6,
      'type': 'group',
      'name': 'Irrigation crew',
      'can_manage': true,
      'is_owner': true,
      'participants': [
        {'user_id': 1, 'name': 'Farm Owner', 'role': 'owner'},
        {'user_id': 2, 'name': 'Kamala', 'role': 'member'},
      ],
    };
    http.Response jsonUtf8(Object value, [int status = 200]) =>
        http.Response.bytes(utf8.encode(jsonEncode(value)), status,
            headers: {'content-type': 'application/json; charset=utf-8'});
    final client = MockClient((request) async {
      final path = request.url.path;
      final method = request.method;
      Map<String, dynamic> body() => request.body.isEmpty
          ? <String, dynamic>{}
          : jsonDecode(request.body) as Map<String, dynamic>;
      if (path == '/auth/login') return _loginOk();
      if (path == '/conversations' && method == 'GET') {
        return jsonUtf8([conversation]);
      }
      if (path == '/conversations/6/messages' && method == 'GET') {
        return jsonUtf8(messages);
      }
      if (path == '/conversations/6/messages' && method == 'POST') {
        final data = body();
        if (data['reply_to_id'] == 9) replyPosts++;
        final sent = {
          'id': 11 + messages.length,
          'conversation_id': 6,
          'sender_user_id': 1,
          'sender_name': 'Farm Owner',
          'body': data['body'],
          'created_at': '2026-12-24T09:40:00Z',
          if (data['reply_to_id'] == 9)
            'reply_to': {'id': 9, 'body': 'Edited note'},
        };
        messages.add(sent);
        return jsonUtf8(sent, 201);
      }
      if (path == '/conversations/6/messages/9' && method == 'PATCH') {
        editPatches++;
        final edited = {
          ...messages.firstWhere((m) => m['id'] == 9),
          'body': body()['body'],
          'edited_at': '2026-12-24T09:35:00Z',
        };
        messages[0] = edited;
        return jsonUtf8(edited);
      }
      if (path == '/conversations/6/messages/10/reactions') {
        reactionPosts++;
        messages[1]['reactions'] = [
          {'emoji': body()['emoji'], 'count': 3, 'mine': true}
        ];
        return jsonUtf8({'reactions': messages[1]['reactions']});
      }
      if (path == '/conversations/6/messages/10/star') {
        messages[1]['starred'] = true;
        return jsonUtf8({'starred': true});
      }
      if (path == '/conversations/6/messages/10/pin') {
        messages[1]['pinned'] = true;
        return jsonUtf8({'pinned': true});
      }
      if (path == '/conversations/6/read') {
        return jsonUtf8({'ok': true});
      }
      return jsonUtf8({'detail': 'not found $path $method'}, 404);
    });
    final api = await _signedInApi(client);
    final controller = AppController(api: api)
      ..phase = SessionPhase.signedIn
      ..user = const UserProfile(
          id: 1, email: 'owner@farm.lk', name: 'Farm Owner', role: 'owner')
      ..chatLoaded = true
      ..conversations = [ChatConversation.fromJson(conversation)]
      ..selectedConversationId = 6;
    addTearDown(controller.dispose);

    await _pumpScreen(tester,
        controller: controller,
        screen: const ChatScreen(),
        light: true,
        size: const Size(1200, 1000));
    await tester.pump(const Duration(milliseconds: 120));
    await tester.pump(const Duration(milliseconds: 120));

    expect(find.text('Original note'), findsOneWidget);
    expect(find.text('Leaf photo'), findsOneWidget);
    expect(find.textContaining('leaf.jpg · clean'), findsOneWidget);
    expect(find.text('👍 2'), findsOneWidget);

    // React to an incoming message via long-press action sheet.
    await tester.longPress(find.text('Leaf photo'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 350));
    expect(find.text('Message actions'), findsOneWidget);
    await tester.tap(find.text('👍'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 150));
    await tester.pump(const Duration(milliseconds: 150));
    expect(reactionPosts, 1);
    expect(find.text('👍 3'), findsOneWidget);

    // Edit an own message.
    await tester.longPress(find.text('Original note'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 350));
    await tester.tap(find.text('Edit'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 150));
    expect(find.text('Editing message'), findsOneWidget);
    await tester.enterText(find.byType(TextField).last, 'Edited note');
    await tester.tap(find.byIcon(Icons.check_rounded));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 150));
    await tester.pump(const Duration(milliseconds: 150));
    expect(editPatches, 1);
    expect(find.text('Edited note'), findsOneWidget);
    expect(find.text('edited'), findsOneWidget);

    // Reply to the edited message.
    await tester.longPress(find.text('Edited note'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 350));
    await tester.tap(find.text('Reply'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 150));
    expect(find.textContaining('Replying to Farm Owner: Edited note'),
        findsOneWidget);
    await tester.enterText(find.byType(TextField).last, 'See attached soil test');
    await tester.tap(find.byIcon(Icons.send_rounded));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump(const Duration(milliseconds: 200));
    expect(replyPosts, 1);
    expect(find.text('See attached soil test'), findsOneWidget);
    expect(find.textContaining('Replying to'), findsNothing);
  });

}
