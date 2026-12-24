import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:trustfarm_mobile/core/api.dart';
import 'package:trustfarm_mobile/core/app_state.dart';
import 'package:trustfarm_mobile/core/design.dart';
import 'package:trustfarm_mobile/core/models.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    FlutterSecureStorage.setMockInitialValues({});
    TfColors.applyTheme(light: false);
  });

  group('communication & AGRO models', () {
    test('parses unread group conversation and message attachments', () {
      final conversation = ChatConversation.fromJson({
        'id': 12,
        'type': 'group',
        'name': 'Irrigation crew',
        'description': 'Field coordination',
        'unread_count': 3,
        'pinned': true,
        'participants': [
          {'user_id': 1, 'name': 'Nimal', 'role': 'owner'},
          {'user_id': 2, 'name': 'Kamala', 'role': 'member'},
        ],
        'last_message': {
          'body': 'Valve 2 is clear',
          'created_at': '2026-12-24T09:30:00Z',
        },
      });
      expect(conversation.title, 'Irrigation crew');
      expect(conversation.isGroup, isTrue);
      expect(conversation.unreadCount, 3);
      expect(conversation.pinned, isTrue);
      expect(conversation.lastMessage, 'Valve 2 is clear');
      expect(conversation.participants, hasLength(2));
      expect(conversation.lastMessageAt, isNotNull);

      final message = ChatMessage.fromJson({
        'id': 44,
        'conversation_id': 12,
        'sender_user_id': 2,
        'sender_name': 'Kamala',
        'body': 'Photo attached',
        'created_at': '2026-12-24T09:31:00Z',
        'reply_to': {'body': 'Send a photo?'},
        'attachments': [
          {'filename': 'leaf.jpg', 'kind': 'image'},
        ],
      });
      expect(message.senderUserId, 2);
      expect(message.replyPreview, 'Send a photo?');
      expect(message.attachmentNames, ['leaf.jpg']);
      expect(message.deleted, isFalse);
    });

    test('parses AGRO threads and degraded provider metadata', () {
      final thread = AssistantThread.fromJson({
        'id': 5,
        'title': 'Soil check',
        'message_count': 4,
        'last_message': {
          'role': 'assistant',
          'content': 'Soil is within band.',
          'created_at': '2026-12-24T10:00:00Z',
        },
      });
      expect(thread.title, 'Soil check');
      expect(thread.lastMessage, 'Soil is within band.');
      expect(thread.messageCount, 4);

      final msg = AssistantMessage.fromJson({
        'id': 7,
        'role': 'assistant',
        'content': 'Deterministic answer',
        'citations': [
          {'label': 'Zone 1 status'},
        ],
        'provider_meta': {'provider': 'deterministic', 'degraded': true},
      });
      expect(msg.isUser, isFalse);
      expect(msg.degraded, isTrue);
      expect(msg.provider, 'deterministic');
      expect(msg.citations, ['Zone 1 status']);
    });
  });

  group('mobile API endpoints', () {
    test('chat send, alert actions and AGRO thread exchange', () async {
      final calls = <String>[];
      final client = MockClient((request) async {
        calls.add('${request.method} ${request.url.path}');
        final path = request.url.path;
        if (path == '/conversations') {
          return http.Response(
              jsonEncode([
                {
                  'id': 3,
                  'type': 'direct',
                  'name': 'Field owner',
                  'unread_count': 1,
                }
              ]),
              200);
        }
        if (path == '/conversations/3/messages' && request.method == 'GET') {
          return http.Response(
              jsonEncode([
                {
                  'id': 1,
                  'conversation_id': 3,
                  'sender_name': 'Owner',
                  'body': 'Hello',
                }
              ]),
              200);
        }
        if (path == '/conversations/3/messages' && request.method == 'POST') {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          expect(body['body'], 'On my way');
          expect(body['client_msg_id'], isNotEmpty);
          return http.Response(
              jsonEncode({
                'id': 2,
                'conversation_id': 3,
                'sender_name': 'Me',
                'body': 'On my way',
              }),
              201);
        }
        if (path == '/alerts/9/acknowledge') {
          return http.Response('{"ok":true}', 200);
        }
        if (path == '/alerts/9/resolve') {
          return http.Response('{"ok":true}', 200);
        }
        if (path == '/assistant/threads' && request.method == 'GET') {
          return http.Response(jsonEncode([]), 200);
        }
        if (path == '/assistant/threads' && request.method == 'POST') {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          expect(body['zone_ids'], [4]);
          return http.Response(
              jsonEncode({'id': 8, 'title': 'Farm Assistant conversation'}),
              201);
        }
        if (path == '/assistant/threads/8/messages' &&
            request.method == 'POST') {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          expect(body['content'], 'Should I irrigate?');
          return http.Response(
              jsonEncode({
                'assistant_message': {
                  'id': 21,
                  'role': 'assistant',
                  'content': 'Check trust first.',
                  'provider_meta': {'degraded': true, 'provider': 'deterministic'},
                }
              }),
              201);
        }
        return http.Response('{"detail":"not found"}', 404);
      });

      final api = TrustFarmApi(baseUrl: 'http://test', client: client);
      final conversations = await api.conversations();
      expect(conversations.data.single.title, 'Field owner');
      final messages = await api.messages(3);
      expect(messages.single.body, 'Hello');
      final sent = await api.sendMessage(3, 'On my way', clientMessageId: 'c1');
      expect(sent.id, 2);
      await api.acknowledgeAlert(9);
      await api.resolveAlert(9, resolutionNote: 'Cleared');
      final thread = await api.createAssistantThread(zoneIds: [4]);
      expect(thread.id, 8);
      final reply = await api.sendAssistantMessage(8, 'Should I irrigate?');
      expect(reply.content, 'Check trust first.');
      expect(reply.degraded, isTrue);
      expect(
        calls,
        containsAllInOrder([
          'GET /conversations',
          'GET /conversations/3/messages',
          'POST /conversations/3/messages',
          'POST /alerts/9/acknowledge',
          'POST /alerts/9/resolve',
          'POST /assistant/threads',
          'POST /assistant/threads/8/messages',
        ]),
      );
      api.dispose();
    });
  });

  group('controller state', () {
    test('theme and language persist across restart and translate labels',
        () async {
      final api = TrustFarmApi(baseUrl: 'http://127.0.0.1:1');
      final first = AppController(api: api);
      await first.boot();
      expect(first.themeMode, 'dark');
      expect(first.language, 'en');
      first.setThemeMode('light');
      first.setLanguage('si');
      await Future<void>.delayed(const Duration(milliseconds: 20));
      expect(first.t('Hello', 'ආයුබෝවන්'), 'ආයුබෝවන්');
      first.dispose();

      final second = AppController(
          api: TrustFarmApi(baseUrl: 'http://127.0.0.1:1'));
      await second.boot();
      expect(second.themeMode, 'light');
      expect(second.language, 'si');
      second.dispose();
    });

    test('chat refresh and send update controller state with mock API',
        () async {
      final client = MockClient((request) async {
        if (request.url.path == '/auth/login') {
          return http.Response(
              jsonEncode({
                'token': 'access',
                'refresh_token': 'refresh',
                'user': {
                  'id': 1,
                  'email': 'owner@farm.lk',
                  'name': 'Owner',
                  'membership_role': 'owner',
                },
              }),
              200);
        }
        if (request.url.path == '/conversations') {
          return http.Response(
              jsonEncode([
                {
                  'id': 3,
                  'type': 'direct',
                  'name': 'Field owner',
                  'last_message': {'body': 'Hello'},
                }
              ]),
              200);
        }
        if (request.url.path == '/conversations/3/messages') {
          return http.Response(
              jsonEncode({
                'id': 2,
                'conversation_id': 3,
                'sender_name': 'Me',
                'body': 'On my way',
              }),
              201);
        }
        if (request.url.path == '/conversations/3/read') {
          return http.Response('{"ok":true}', 200);
        }
        return http.Response('{}', 404);
      });
      final api = TrustFarmApi(baseUrl: 'http://test', client: client);
      await api.login('owner@farm.lk', 'secret');
      final controller = AppController(api: api);
      // Simulate a signed-in session without hitting the network again.
      controller.setLanguage('en');
      controller.phase = SessionPhase.signedIn;
      await controller.refreshChat();
      expect(controller.conversations, hasLength(1));
      expect(controller.chatLoaded, isTrue);
      final sent = await controller.sendChatMessage(3, 'On my way');
      expect(sent?.id, 2);
      controller.dispose();
    });
  });

  test('light palette swaps semantic tokens and restores dark', () {
    expect(TfColors.isLight, isFalse);
    final darkText = TfColors.text;
    TfColors.applyTheme(light: true);
    expect(TfColors.isLight, isTrue);
    expect(TfColors.text, isNot(darkText));
    expect(TfColors.mint, const Color(0xFF128552));
    TfColors.applyTheme(light: false);
    expect(TfColors.isLight, isFalse);
    expect(TfColors.text, darkText);
  });
}
