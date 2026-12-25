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


    test('parses communication extras, calls, notifications, push and field ops',
        () {
      final msg = ChatMessage.fromJson({
        'id': 70,
        'conversation_id': 9,
        'sender_user_id': 2,
        'sender_name': 'Kamala',
        'body': 'Updated',
        'created_at': '2026-12-24T09:00:00Z',
        'edited_at': '2026-12-24T09:01:00Z',
        'reply_to_id': 12,
        'reply_to': {'id': 12, 'body': 'Original'},
        'starred': true,
        'pinned': true,
        'reactions': [
          {'emoji': '👍', 'count': 2, 'mine': true}
        ],
        'attachments': [
          {
            'id': 3,
            'filename': 'note.m4a',
            'mime': 'audio/mp4',
            'kind': 'voice',
            'duration_ms': 4200,
            'scan_status': 'clean',
            'scan_engine': 'clamav',
          }
        ],
      });
      expect(msg.edited, isTrue);
      expect(msg.replyToId, 12);
      expect(msg.replyPreview, 'Original');
      expect(msg.starred, isTrue);
      expect(msg.reactions.single.mine, isTrue);
      expect(msg.attachments.single.isVoice, isTrue);
      expect(msg.attachments.single.isClean, isTrue);
      expect(msg.attachments.single.scanEngine, 'clamav');

      final contact = ChatContact.fromJson(
          {'user_id': 2, 'name': 'Kamala', 'role': 'member'});
      expect(contact.name, 'Kamala');

      final call = CallSession.fromJson({
        'id': 4,
        'conversation_id': 9,
        'kind': 'video',
        'status': 'ringing',
        'initiator_id': 2,
        'initiator_name': 'Kamala',
        'my_status': 'invited',
        'participants': [
          {'user_id': 1, 'name': 'Owner', 'status': 'invited'},
          {'user_id': 2, 'name': 'Kamala', 'status': 'accepted'},
        ],
      });
      expect(call.isIncoming, isTrue);
      expect(call.isActive, isTrue);
      expect(call.participants, hasLength(2));

      final ice = IceConfig.fromJson({
        'ice_servers': [
          {
            'urls': ['stun:stun.example.org:3478']
          }
        ],
        'stun_configured': true,
        'turn_configured': false,
        'turn_ephemeral': false,
        'sfu': {'configured': false},
        'note': 'No TURN configured',
      });
      expect(ice.stunConfigured, isTrue);
      expect(ice.turnConfigured, isFalse);
      expect(ice.sfuConfigured, isFalse);
      expect(ice.iceServers, hasLength(1));

      final notif = NotificationItem.fromJson({
        'id': 5,
        'type': 'task.assigned',
        'severity': 'warning',
        'title': 'Inspect pump',
        'body': 'Zone 2',
        'resource_type': 'task',
        'resource_id': 11,
        'created_at': '2026-12-24T09:00:00Z',
      });
      expect(notif.read, isFalse);
      expect(notif.resourceId, '11');

      final prefs = NotificationPrefs.fromJson({
        'alert_severity_min': 'critical',
        'quiet_hours': {
          'enabled': true,
          'start': '22:00',
          'end': '06:00',
          'allow_critical': false,
        },
        'email_enabled': false,
        'push_enabled': true,
        'sms_enabled': false,
        'categories': {'chat': false, 'tasks': true},
        'timezone': 'Asia/Colombo',
      });
      expect(prefs.quietEnabled, isTrue);
      expect(prefs.allowCritical, isFalse);
      expect(prefs.toJson()['timezone'], 'Asia/Colombo');
      final updated = prefs.copyWith(alertSeverityMin: 'info');
      expect(updated.alertSeverityMin, 'info');
      expect(updated.pushEnabled, isTrue);

      final push = PushConfigInfo.fromJson({
        'web_push': {'enabled': false, 'vapid_public_key': null},
        'platforms': {
          'web': {'provider': 'webpush', 'configured': false},
          'android': {'provider': 'fcm', 'configured': true},
          'ios': {'provider': 'apns', 'configured': false},
        },
        'push_enabled': true,
        'categories': ['alerts', 'chat'],
        'worker_running': true,
      });
      expect(push.webPushEnabled, isFalse);
      expect(push.configuredFor('android'), isTrue);
      expect(push.configuredFor('ios'), isFalse);
      expect(push.workerRunning, isTrue);

      final device = PushDeviceInfo.fromJson({
        'id': 9,
        'platform': 'android',
        'device_name': 'Field phone',
        'enabled': true,
        'revoked': false,
        'failure_count': 1,
        'last_seen_at': '2026-12-24T09:00:00Z',
      });
      expect(device.deviceName, 'Field phone');
      expect(device.failureCount, 1);

      final task = TrustTask.fromJson({
        'id': 3,
        'farm_id': 1,
        'farm_name': 'Green Farm',
        'title': 'Check valve',
        'status': 'open',
        'priority': 'high',
      });
      expect(task.title, 'Check valve');
      expect(task.overdue, isFalse);

      final order = WorkOrder.fromJson({
        'id': 8,
        'farm_id': 1,
        'farm_name': 'Green Farm',
        'type': 'repair',
        'status': 'in_progress',
        'notes': 'Leaking connector',
      });
      expect(order.type, 'repair');
      expect(order.status, 'in_progress');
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


    test('chat, calls, notifications, push and field ops API routes', () async {
      final seen = <String>[];
      final client = MockClient((request) async {
        final path = request.url.path;
        final method = request.method;
        seen.add('$method $path');
        Map<String, dynamic> body() => request.body.isEmpty
            ? <String, dynamic>{}
            : jsonDecode(request.body) as Map<String, dynamic>;
        if (path == '/chat/contacts') {
          return http.Response(jsonEncode([
            {'user_id': 2, 'name': 'Kamala', 'role': 'member'}
          ]), 200);
        }
        if (path == '/conversations' && method == 'POST') {
          expect(body()['participant_user_ids'], [2]);
          return http.Response(
              jsonEncode({
                'id': 20,
                'type': 'group',
                'name': 'Pump crew',
                'participants': [
                  {'user_id': 1, 'name': 'Owner'},
                  {'user_id': 2, 'name': 'Kamala'}
                ],
                'can_manage': true,
                'is_owner': true,
              }),
              201);
        }
        if (path == '/conversations/20' && method == 'PATCH') {
          expect(body()['name'], 'Pump team');
          return http.Response(
              jsonEncode({'id': 20, 'type': 'group', 'name': 'Pump team'}),
              200);
        }
        if (path == '/conversations/20/participants' && method == 'POST') {
          expect(body()['user_id'], 3);
          return http.Response(
              jsonEncode({'id': 20, 'type': 'group', 'name': 'Pump team'}),
              200);
        }
        if (path == '/conversations/20/participants/3' && method == 'DELETE') {
          return http.Response('{"ok":true}', 200);
        }
        if (path == '/conversations/20/state' && method == 'PUT') {
          expect(body()['muted'], isTrue);
          return http.Response(
              jsonEncode({
                'id': 20,
                'type': 'group',
                'name': 'Pump team',
                'muted': true
              }),
              200);
        }
        if (path == '/conversations/20/messages/9' && method == 'PATCH') {
          expect(body()['body'], 'Fixed');
          return http.Response(
              jsonEncode({
                'id': 9,
                'conversation_id': 20,
                'sender_name': 'Me',
                'body': 'Fixed',
                'edited_at': '2026-12-24T09:10:00Z'
              }),
              200);
        }
        if (path == '/conversations/20/messages/9/reactions') {
          expect(body()['emoji'], '👍');
          return http.Response.bytes(
              utf8.encode(jsonEncode({
                'reactions': [
                  {'emoji': '👍', 'count': 1, 'mine': true}
                ]
              })),
              200,
              headers: {'content-type': 'application/json; charset=utf-8'});
        }
        if (path == '/conversations/20/messages/9/star') {
          return http.Response('{"starred":true}', 200);
        }
        if (path == '/conversations/20/messages/9/pin') {
          return http.Response('{"pinned":true}', 200);
        }
        if (path == '/conversations/20/messages/9' && method == 'DELETE') {
          return http.Response('{"ok":true}', 200);
        }
        if (path == '/chat/ice-config') {
          return http.Response(
              jsonEncode({
                'ice_servers': [],
                'stun_configured': true,
                'turn_configured': false,
                'sfu': {'configured': false}
              }),
              200);
        }
        if (path == '/conversations/20/calls' && method == 'POST') {
          expect(body()['kind'], 'video');
          return http.Response(
              jsonEncode({
                'id': 6,
                'conversation_id': 20,
                'kind': 'video',
                'status': 'ringing',
                'initiator_id': 1,
                'initiator_name': 'Owner'
              }),
              201);
        }
        if (path == '/conversations/20/calls' && method == 'GET') {
          return http.Response(
              jsonEncode([
                {
                  'id': 6,
                  'conversation_id': 20,
                  'kind': 'video',
                  'status': 'ended',
                  'initiator_id': 1
                }
              ]),
              200);
        }
        if (path == '/calls/6/accept' || path == '/calls/6/end') {
          return http.Response(
              jsonEncode({
                'id': 6,
                'conversation_id': 20,
                'kind': 'video',
                'status': 'active',
                'initiator_id': 1
              }),
              200);
        }
        if (path == '/notifications') {
          return http.Response(
              jsonEncode({
                'items': [
                  {
                    'id': 4,
                    'type': 'task.assigned',
                    'severity': 'warning',
                    'title': 'Check valve',
                    'body': 'North zone',
                  }
                ],
                'unread': 1,
              }),
              200);
        }
        if (path == '/notifications/4/read' || path == '/notifications/read-all') {
          return http.Response('{"ok":true}', 200);
        }
        if (path == '/notifications/preferences' && method == 'GET') {
          return http.Response(
              jsonEncode({
                'alert_severity_min': 'warning',
                'quiet_hours': {},
                'push_enabled': false,
                'categories': {},
              }),
              200);
        }
        if (path == '/notifications/preferences' && method == 'PUT') {
          expect(body()['push_enabled'], isTrue);
          return http.Response(
              jsonEncode({
                'alert_severity_min': 'warning',
                'quiet_hours': {},
                'push_enabled': true,
                'categories': {},
              }),
              200);
        }
        if (path == '/push/config') {
          return http.Response(
              jsonEncode({
                'web_push': {'enabled': false},
                'platforms': {
                  'android': {'configured': true},
                  'ios': {'configured': false}
                },
                'push_enabled': true,
                'categories': ['alerts'],
                'worker_running': true,
              }),
              200);
        }
        if (path == '/push/devices' && method == 'GET') {
          return http.Response(
              jsonEncode({
                'items': [
                  {
                    'id': 5,
                    'platform': 'android',
                    'device_name': 'Phone',
                    'enabled': true
                  }
                ],
                'active': 1,
                'max_devices': 5,
              }),
              200);
        }
        if (path == '/push/devices' && method == 'POST') {
          expect(body()['token'], 'fcm-token-1234');
          return http.Response(
              jsonEncode({
                'id': 6,
                'platform': 'android',
                'device_name': 'Phone 2',
                'enabled': true
              }),
              201);
        }
        if (path == '/push/devices/5' && method == 'DELETE') {
          return http.Response('{"ok":true}', 200);
        }
        if (path == '/tasks' && method == 'GET') {
          return http.Response(
              jsonEncode([
                {
                  'id': 1,
                  'farm_id': 1,
                  'farm_name': 'Green Farm',
                  'title': 'Check valve',
                  'status': 'open'
                }
              ]),
              200);
        }
        if (path == '/tasks' && method == 'POST') {
          expect(body()['title'], 'New task');
          return http.Response(
              jsonEncode({
                'id': 2,
                'farm_id': 1,
                'title': 'New task',
                'status': 'open'
              }),
              201);
        }
        if (path == '/tasks/1' && method == 'PATCH') {
          expect(body()['status'], 'in_progress');
          return http.Response(
              jsonEncode({
                'id': 1,
                'farm_id': 1,
                'title': 'Check valve',
                'status': 'in_progress'
              }),
              200);
        }
        if (path == '/tasks/1/updates' && method == 'POST') {
          expect(body()['body'], 'Valve opened');
          return http.Response('{"id":1,"body":"Valve opened"}', 201);
        }
        if (path == '/tasks/1/updates' && method == 'GET') {
          return http.Response(jsonEncode([
            {'id': 1, 'body': 'Valve opened'}
          ]), 200);
        }
        if (path == '/work-orders' && method == 'GET') {
          return http.Response(
              jsonEncode([
                {
                  'id': 3,
                  'farm_id': 1,
                  'type': 'repair',
                  'status': 'open'
                }
              ]),
              200);
        }
        if (path == '/work-orders' && method == 'POST') {
          expect(body()['type'], 'inspect');
          return http.Response(
              jsonEncode({
                'id': 4,
                'farm_id': 1,
                'type': 'inspect',
                'status': 'open'
              }),
              201);
        }
        if (path == '/work-orders/4' && method == 'PATCH') {
          expect(body()['status'], 'scheduled');
          return http.Response(
              jsonEncode({
                'id': 4,
                'farm_id': 1,
                'type': 'inspect',
                'status': 'scheduled'
              }),
              200);
        }
        return http.Response('{"detail":"not found $path $method"}', 404);
      });
      final api = TrustFarmApi(baseUrl: 'http://test', client: client);
      expect((await api.chatContacts()).data.single.name, 'Kamala');
      final group = await api.createConversation(
          name: 'Pump crew', participantUserIds: [2]);
      expect(group.canManage, isTrue);
      expect(group.isOwner, isTrue);
      expect((await api.updateConversation(20, name: 'Pump team')).title,
          'Pump team');
      await api.addParticipant(20, 3);
      await api.removeParticipant(20, 3);
      expect((await api.updateConversationState(20, muted: true)).muted, isTrue);
      expect(
          (await api.editMessage(20, 9, 'Fixed')).edited, isTrue);
      expect((await api.toggleReaction(20, 9, '👍')).single.mine, isTrue);
      expect(await api.toggleStar(20, 9), isTrue);
      expect(await api.togglePin(20, 9), isTrue);
      await api.deleteMessage(20, 9);
      expect((await api.iceConfig()).stunConfigured, isTrue);
      final call = await api.startCall(20, kind: 'video');
      expect(call.kind, 'video');
      expect((await api.conversationCalls(20)).single.status, 'ended');
      expect((await api.acceptCall(6)).status, 'active');
      expect((await api.endCall(6)).status, 'active');

      final notifications = await api.notifications();
      expect(notifications.data.items.single.title, 'Check valve');
      expect(notifications.data.unread, 1);
      await api.markNotificationRead(4);
      await api.markAllNotificationsRead();
      final prefs = await api.notificationPrefs();
      expect(prefs.pushEnabled, isFalse);
      expect((await api.updateNotificationPrefs(
              prefs.copyWith(pushEnabled: true)))
          .pushEnabled, isTrue);
      final push = await api.pushConfig();
      expect(push.configuredFor('android'), isTrue);
      expect((await api.pushDevices()).single.deviceName, 'Phone');
      expect(
          (await api.registerPushDevice(
                  platform: 'android',
                  token: 'fcm-token-1234',
                  deviceName: 'Phone 2'))
              .id,
          6);
      await api.revokePushDevice(5);

      expect((await api.tasks()).data.single.title, 'Check valve');
      expect(
          (await api.createTask(farmId: 1, title: 'New task')).title,
          'New task');
      expect((await api.updateTask(1, status: 'in_progress')).status,
          'in_progress');
      await api.addTaskUpdate(1, 'Valve opened');
      expect((await api.taskUpdates(1)).single['body'], 'Valve opened');
      expect((await api.workOrders()).data.single.type, 'repair');
      expect((await api.createWorkOrder(farmId: 1)).id, 4);
      expect((await api.updateWorkOrder(4, status: 'scheduled')).status,
          'scheduled');
      expect(seen, contains('DELETE /conversations/20/participants/3'));
      expect(seen, contains('PUT /conversations/20/state'));
      expect(seen, contains('PATCH /conversations/20/messages/9'));
      expect(seen, contains('DELETE /push/devices/5'));
      api.dispose();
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

    test('controller drives notifications, push, field ops and chat mutations',
        () async {
      var prefs = <String, dynamic>{
        'alert_severity_min': 'warning',
        'quiet_hours': <String, dynamic>{},
        'push_enabled': false,
        'categories': <String, dynamic>{},
        'timezone': 'UTC',
      };
      var notifications = <Map<String, dynamic>>[
        {
          'id': 4,
          'type': 'task.assigned',
          'severity': 'warning',
          'title': 'Check valve',
          'body': 'North zone',
          'read_at': null,
        }
      ];
      var tasks = <Map<String, dynamic>>[
        {
          'id': 1,
          'farm_id': 1,
          'farm_name': 'Green Farm',
          'title': 'Check valve',
          'status': 'open'
        }
      ];
      var orders = <Map<String, dynamic>>[
        {
          'id': 3,
          'farm_id': 1,
          'type': 'repair',
          'status': 'open'
        }
      ];
      var messages = <Map<String, dynamic>>[
        {
          'id': 9,
          'conversation_id': 20,
          'sender_user_id': 1,
          'sender_name': 'Owner',
          'body': 'Original',
          'edited_at': null,
          'starred': false,
          'pinned': false,
          'reactions': <Map<String, dynamic>>[],
        }
      ];
      var calls = <Map<String, dynamic>>[];
      var devices = <Map<String, dynamic>>[
        {
          'id': 5,
          'platform': 'android',
          'device_name': 'Phone',
          'enabled': true,
          'revoked': false,
        }
      ];
      final client = MockClient((request) async {
        final path = request.url.path;
        final method = request.method;
        Map<String, dynamic> body() => request.body.isEmpty
            ? <String, dynamic>{}
            : jsonDecode(request.body) as Map<String, dynamic>;
        if (path == '/notifications') {
          return http.Response(
              jsonEncode({
                'items': notifications,
                'unread': notifications.where((n) => n['read_at'] == null).length,
              }),
              200);
        }
        if (path == '/notifications/4/read') {
          notifications[0]['read_at'] = '2026-12-24T10:00:00Z';
          return http.Response('{"ok":true}', 200);
        }
        if (path == '/notifications/read-all') {
          for (final n in notifications) {
            n['read_at'] = '2026-12-24T10:00:00Z';
          }
          return http.Response('{"ok":true}', 200);
        }
        if (path == '/notifications/preferences' && method == 'GET') {
          return http.Response(jsonEncode(prefs), 200);
        }
        if (path == '/notifications/preferences' && method == 'PUT') {
          prefs = body();
          return http.Response(jsonEncode(prefs), 200);
        }
        if (path == '/push/config') {
          return http.Response(
              jsonEncode({
                'web_push': {'enabled': false},
                'platforms': {
                  'android': {'configured': true},
                  'ios': {'configured': false}
                },
                'push_enabled': prefs['push_enabled'],
                'categories': ['alerts', 'tasks', 'work_orders', 'chat', 'system'],
                'worker_running': true,
              }),
              200);
        }
        if (path == '/push/devices' && method == 'GET') {
          return http.Response(jsonEncode({'items': devices}), 200);
        }
        if (path == '/push/devices' && method == 'POST') {
          final created = {
            'id': 6,
            'platform': body()['platform'],
            'device_name': body()['device_name'],
            'enabled': true,
            'revoked': false,
          };
          devices = [created, ...devices];
          return http.Response(jsonEncode(created), 201);
        }
        if (path == '/push/devices/5' && method == 'DELETE') {
          devices = devices
              .map((d) => d['id'] == 5
                  ? {...d, 'enabled': false, 'revoked': true}
                  : d)
              .toList();
          return http.Response('{"ok":true}', 200);
        }
        if (path == '/tasks' && method == 'GET') {
          return http.Response(jsonEncode(tasks), 200);
        }
        if (path == '/tasks' && method == 'POST') {
          final created = {
            'id': 2,
            'farm_id': body()['farm_id'],
            'title': body()['title'],
            'status': 'open',
          };
          tasks = [created, ...tasks];
          return http.Response(jsonEncode(created), 201);
        }
        if (path == '/tasks/1' && method == 'PATCH') {
          tasks = tasks
              .map((t) => t['id'] == 1 ? {...t, ...body()} : t)
              .toList();
          return http.Response(
              jsonEncode(tasks.firstWhere((t) => t['id'] == 1)), 200);
        }
        if (path == '/tasks/1/updates' && method == 'POST') {
          return http.Response('{"ok":true}', 201);
        }
        if (path == '/work-orders' && method == 'GET') {
          return http.Response(jsonEncode(orders), 200);
        }
        if (path == '/work-orders' && method == 'POST') {
          final created = {
            'id': 4,
            'farm_id': body()['farm_id'],
            'type': body()['type'],
            'status': 'open',
          };
          orders = [created, ...orders];
          return http.Response(jsonEncode(created), 201);
        }
        if (path == '/work-orders/4' && method == 'PATCH') {
          orders = orders
              .map((o) => o['id'] == 4 ? {...o, ...body()} : o)
              .toList();
          return http.Response(
              jsonEncode(orders.firstWhere((o) => o['id'] == 4)), 200);
        }
        if (path == '/chat/contacts') {
          return http.Response(
              jsonEncode([
                {'user_id': 2, 'name': 'Kamala', 'role': 'member'}
              ]),
              200);
        }
        if (path == '/conversations' && method == 'POST') {
          return http.Response(
              jsonEncode({
                'id': 20,
                'type': 'group',
                'name': body()['name'],
                'participants': [
                  {'user_id': 1, 'name': 'Owner'},
                  {'user_id': 2, 'name': 'Kamala'}
                ],
                'can_manage': true,
                'is_owner': true,
              }),
              201);
        }
        if (path == '/conversations/20' && method == 'PATCH') {
          return http.Response(
              jsonEncode({
                'id': 20,
                'type': 'group',
                'name': body()['name'],
                'participants': [
                  {'user_id': 1, 'name': 'Owner'},
                  {'user_id': 2, 'name': 'Kamala'}
                ],
                'can_manage': true,
                'is_owner': true,
              }),
              200);
        }
        if (path == '/conversations/20/participants' && method == 'POST') {
          return http.Response(
              jsonEncode({
                'id': 20,
                'type': 'group',
                'name': 'Pump team',
                'participants': [
                  {'user_id': 1, 'name': 'Owner'},
                  {'user_id': 2, 'name': 'Kamala'},
                  {'user_id': 3, 'name': 'Nimal'}
                ],
                'can_manage': true,
              }),
              200);
        }
        if (path == '/conversations/20/participants/3' && method == 'DELETE') {
          return http.Response('{"ok":true}', 200);
        }
        if (path == '/conversations/20/state' && method == 'PUT') {
          return http.Response(
              jsonEncode({
                'id': 20,
                'type': 'group',
                'name': 'Pump team',
                'participants': [
                  {'user_id': 1, 'name': 'Owner'}
                ],
                'can_manage': true,
                ...body(),
              }),
              200);
        }
        if (path == '/conversations/20/messages' && method == 'GET') {
          return http.Response.bytes(
              utf8.encode(jsonEncode(messages)), 200,
              headers: {'content-type': 'application/json; charset=utf-8'});
        }
        if (path == '/conversations/20/messages/9' && method == 'PATCH') {
          messages = messages
              .map((m) => m['id'] == 9
                  ? {...m, 'body': body()['body'], 'edited_at': '2026-12-24T10:01:00Z'}
                  : m)
              .toList();
          return http.Response(
              jsonEncode(messages.firstWhere((m) => m['id'] == 9)), 200);
        }
        if (path == '/conversations/20/messages/9/reactions') {
          messages[0]['reactions'] = [
            {'emoji': body()['emoji'], 'count': 1, 'mine': true}
          ];
          return http.Response.bytes(
              utf8.encode(jsonEncode({'reactions': messages[0]['reactions']})),
              200,
              headers: {'content-type': 'application/json; charset=utf-8'});
        }
        if (path == '/conversations/20/messages/9/star') {
          messages[0]['starred'] = true;
          return http.Response('{"starred":true}', 200);
        }
        if (path == '/conversations/20/messages/9/pin') {
          messages[0]['pinned'] = true;
          return http.Response('{"pinned":true}', 200);
        }
        if (path == '/conversations/20/messages/9' && method == 'DELETE') {
          messages[0]['deleted'] = true;
          return http.Response('{"ok":true}', 200);
        }
        if (path == '/chat/ice-config') {
          return http.Response(
              jsonEncode({
                'ice_servers': [],
                'turn_configured': false,
                'sfu': {'configured': false}
              }),
              200);
        }
        if (path == '/conversations/20/calls' && method == 'GET') {
          return http.Response(jsonEncode(calls), 200);
        }
        if (path == '/conversations/20/calls' && method == 'POST') {
          final created = {
            'id': 7,
            'conversation_id': 20,
            'kind': body()['kind'],
            'status': 'ringing',
            'initiator_id': 1,
            'initiator_name': 'Owner',
          };
          calls = [created, ...calls];
          return http.Response(jsonEncode(created), 201);
        }
        if (path == '/calls/7/accept' || path == '/calls/7/end') {
          calls = calls
              .map((c) => c['id'] == 7
                  ? {...c, 'status': method == 'POST' ? 'active' : c['status']}
                  : c)
              .toList();
          return http.Response(jsonEncode(calls.first), 200);
        }
        return http.Response('{"detail":"not found $path $method"}', 404);
      });
      final api = TrustFarmApi(baseUrl: 'http://test', client: client);
      final controller = AppController(api: api)
        ..phase = SessionPhase.signedIn
        ..user = const UserProfile(
            id: 1, email: 'owner@farm.lk', name: 'Owner', role: 'owner');
      addTearDown(controller.dispose);

      await controller.refreshNotifications();
      expect(controller.notifications, hasLength(1));
      expect(controller.unreadNotifications, 1);
      expect(await controller.markNotificationRead(4), isTrue);
      expect(controller.unreadNotifications, 0);
      // Reset read state to prove bulk mark-read.
      notifications[0]['read_at'] = null;
      await controller.refreshNotifications();
      expect(await controller.markAllNotificationsRead(), isTrue);
      expect(controller.unreadNotifications, 0);

      await controller.loadNotificationPrefs();
      expect(controller.notificationPrefs?.pushEnabled, isFalse);
      expect(
          await controller.saveNotificationPrefs(controller.notificationPrefs!
              .copyWith(pushEnabled: true, alertSeverityMin: 'critical')),
          isTrue);
      expect(controller.notificationPrefs?.pushEnabled, isTrue);
      expect(controller.notificationPrefs?.alertSeverityMin, 'critical');

      await controller.loadPushSettings();
      expect(controller.pushConfig?.configuredFor('android'), isTrue);
      expect(controller.pushDevices, hasLength(1));
      expect(
          await controller.registerPushDevice(
              platform: 'android',
              token: 'fcm-token-1234',
              deviceName: 'Phone 2'),
          isTrue);
      expect(controller.pushDevices, hasLength(2));
      expect(await controller.revokePushDevice(5), isTrue);
      expect(controller.pushDevices.firstWhere((d) => d.id == 5).revoked, isTrue);

      await controller.refreshFieldOps();
      expect(controller.tasks.single.title, 'Check valve');
      expect(controller.workOrders.single.type, 'repair');
      expect(
          (await controller.createTask(farmId: 1, title: 'New task'))?.id, 2);
      expect(controller.tasks, hasLength(2));
      expect(await controller.updateTaskStatus(1, 'in_progress'), isTrue);
      expect(controller.tasks.firstWhere((t) => t.id == 1).status,
          'in_progress');
      expect(await controller.addTaskUpdate(1, 'Valve opened'), isTrue);
      expect((await controller.createWorkOrder(farmId: 1))?.id, 4);
      expect(controller.workOrders, hasLength(2));
      expect(await controller.updateWorkOrderStatus(4, 'scheduled'), isTrue);
      expect(controller.workOrders.firstWhere((w) => w.id == 4).status,
          'scheduled');

      await controller.loadContacts();
      expect(controller.chatContacts.single.name, 'Kamala');
      final group = await controller.createConversation(
          name: 'Pump crew', participantUserIds: [2]);
      expect(group?.id, 20);
      expect(controller.selectedConversationId, 20);
      expect((await controller.updateConversation(20, name: 'Pump team'))?.title,
          'Pump team');
      expect(await controller.addParticipant(20, 3), isTrue);
      expect(controller.conversations.first.participants, hasLength(3));
      expect(await controller.removeParticipant(20, 3), isTrue);
      expect(controller.conversations.first.participants, hasLength(2));
      expect(await controller.updateConversationState(20, muted: true), isTrue);
      expect(controller.conversations.first.muted, isTrue);
      expect(await controller.editMessage(20, 9, 'Fixed'), isTrue);
      expect(controller.chatMessages[20]!.single.body, 'Fixed');
      expect(await controller.toggleReaction(20, 9, '👍'), isTrue);
      expect(controller.chatMessages[20]!.single.reactions.single.emoji, '👍');
      expect(await controller.toggleStar(20, 9), isTrue);
      expect(controller.chatMessages[20]!.single.starred, isTrue);
      expect(await controller.togglePin(20, 9), isTrue);
      expect(controller.chatMessages[20]!.single.pinned, isTrue);
      expect(await controller.deleteMessage(20, 9), isTrue);
      expect(controller.chatMessages[20]!.single.deleted, isTrue);

      expect((await controller.loadIceConfig())?.turnConfigured, isFalse);
      final call = await controller.startCall(20, kind: 'video');
      expect(call?.kind, 'video');
      expect(controller.callsByConversation[20], hasLength(1));
      expect((await controller.callAction(20, 7, 'accept'))?.status, 'active');
      expect((await controller.callAction(20, 7, 'end'))?.status, 'active');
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
