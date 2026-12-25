import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

import 'models.dart';

/// Set with:
/// flutter run --dart-define=API_URL=http://192.168.1.20:8000
const String _configuredUrl = String.fromEnvironment('API_URL');

String resolveBaseUrl() {
  if (_configuredUrl.isNotEmpty) {
    return _configuredUrl.replaceAll(RegExp(r'/+$'), '');
  }
  if (kIsWeb) return 'http://localhost:8000';
  if (defaultTargetPlatform == TargetPlatform.android) {
    return 'http://10.0.2.2:8000';
  }
  return 'http://localhost:8000';
}

class ApiFailure implements Exception {
  const ApiFailure(this.message, {this.statusCode});

  final String message;
  final int? statusCode;

  @override
  String toString() => message;
}

class UnauthorizedFailure extends ApiFailure {
  const UnauthorizedFailure(
      [super.message = 'Your session has expired. Please sign in again.'])
      : super(statusCode: 401);

  @override
  String toString() => message;
}

class TrustFarmApi {
  TrustFarmApi({String? baseUrl, http.Client? client})
      : baseUrl = baseUrl ?? resolveBaseUrl(),
        _client = client ?? http.Client();

  final String baseUrl;
  final http.Client _client;

  static const _tokenKey = 'token';
  static const _refreshKey = 'refresh_token';
  static const _userKey = 'session:user';
  static const _cachePrefix = 'cache:v2:';

  final FlutterSecureStorage _secure = const FlutterSecureStorage(
    aOptions: AndroidOptions(encryptedSharedPreferences: true),
  );

  String? _token;
  String? _refreshToken;
  Future<bool>? _refreshFuture;
  UserProfile? _user;

  UserProfile? get currentUser => _user;
  bool get hasToken => _token != null;

  // ---------------------------------------------------------------- session

  Future<UserProfile?> restoreSession() async {
    _token = await _readToken();
    _refreshToken = await _readRefreshToken();
    if (_token == null && _refreshToken == null) return null;

    final prefs = await SharedPreferences.getInstance();
    final cachedUser = prefs.getString(_userKey);
    if (cachedUser != null) {
      try {
        _user = UserProfile.fromJson(
            jsonDecode(cachedUser) as Map<String, dynamic>);
      } catch (_) {
        _user = null;
      }
    }

    try {
      final user = await me();
      await _saveUser(user);
      return user;
    } on UnauthorizedFailure {
      await _clearLocalSession();
      return null;
    } on ApiFailure {
      // Offline start with a previously verified identity is allowed. Data is
      // served from the last known cache by the dashboard.
      if (_user != null) return _user;
      return null;
    }
  }

  Future<UserProfile> login(String email, String password,
      {String? mfaCode}) async {
    final response = await _send(
      'POST',
      '/auth/login',
      body: {
        'email': email.trim(),
        'password': password,
        if (mfaCode != null && mfaCode.trim().isNotEmpty)
          'mfa_code': mfaCode.trim(),
      },
      authenticated: false,
    );
    final map = _asMap(response);
    final token = map['token'];
    if (token is! String || token.isEmpty) {
      throw const ApiFailure('The server returned an invalid session.');
    }
    _token = token;
    await _writeToken(token);
    final refresh = map['refresh_token'];
    if (refresh is String && refresh.isNotEmpty) {
      _refreshToken = refresh;
      await _writeRefreshToken(refresh);
    }
    final rawUser = map['user'];
    final user = rawUser is Map<String, dynamic>
        ? UserProfile.fromJson(rawUser)
        : await me();
    await _saveUser(user);
    return user;
  }

  Future<UserProfile> me() async =>
      UserProfile.fromJson(_asMap(await _send('GET', '/me')));

  Future<void> logout() async {
    final token = _token;
    final refresh = _refreshToken;
    if (token != null || refresh != null) {
      try {
        await _client
            .post(
              Uri.parse('$baseUrl/auth/logout'),
              headers: <String, String>{
                'Accept': 'application/json',
                'Content-Type': 'application/json',
                if (token != null) 'Authorization': 'Bearer $token',
              },
              body: jsonEncode({
                if (refresh != null) 'refresh_token': refresh,
              }),
            )
            .timeout(const Duration(seconds: 3));
      } catch (_) {
        // Best-effort server revocation; local credentials are always cleared.
      }
    }
    await _clearLocalSession();
  }

  Future<void> _clearLocalSession() async {
    _token = null;
    _refreshToken = null;
    _user = null;
    await _deleteToken();
    await _deleteRefreshToken();
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(_userKey);
    final keys =
        prefs.getKeys().where((k) => k.startsWith(_cachePrefix)).toList();
    for (final key in keys) {
      await prefs.remove(key);
    }
  }

  Future<void> clearCache() async {
    final prefs = await SharedPreferences.getInstance();
    final keys =
        prefs.getKeys().where((k) => k.startsWith(_cachePrefix)).toList();
    for (final key in keys) {
      await prefs.remove(key);
    }
  }

  Future<int> cachedResponseCount() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs
        .getKeys()
        .where((k) => k.startsWith(_cachePrefix) && !k.endsWith(':time'))
        .length;
  }

  // ------------------------------------------------------------------- data

  Future<Fetched<List<ZoneInfo>>> zones() async {
    final fetched = await _getCached('/zones');
    final list = fetched.data is List ? fetched.data as List : const [];
    return Fetched(
      data: list
          .whereType<Map<String, dynamic>>()
          .map(ZoneInfo.fromJson)
          .toList(),
      offline: fetched.offline,
      cachedAt: fetched.cachedAt,
    );
  }

  Future<Fetched<ZoneStatus>> zoneStatus(int zoneId) async {
    final fetched = await _getCached('/zones/$zoneId/status');
    return Fetched(
      data: ZoneStatus.fromJson(fetched.data is Map<String, dynamic>
          ? fetched.data as Map<String, dynamic>
          : const {}),
      offline: fetched.offline,
      cachedAt: fetched.cachedAt,
    );
  }

  Future<Fetched<List<Reading>>> readings(int zoneId, {int hours = 24}) async {
    final fetched = await _getCached('/zones/$zoneId/readings?hours=$hours');
    final list = fetched.data is List ? fetched.data as List : const [];
    return Fetched(
      data:
          list.whereType<Map<String, dynamic>>().map(Reading.fromJson).toList(),
      offline: fetched.offline,
      cachedAt: fetched.cachedAt,
    );
  }

  Future<Fetched<List<TrustPoint>>> trustHistory(int zoneId,
      {int hours = 24}) async {
    final fetched =
        await _getCached('/zones/$zoneId/trust-history?hours=$hours');
    final list = fetched.data is List ? fetched.data as List : const [];
    return Fetched(
      data: list
          .whereType<Map<String, dynamic>>()
          .map(TrustPoint.fromJson)
          .toList(),
      offline: fetched.offline,
      cachedAt: fetched.cachedAt,
    );
  }

  Future<Fetched<List<AlertInfo>>> alerts() async {
    final fetched = await _getCached('/alerts');
    final list = fetched.data is List ? fetched.data as List : const [];
    return Fetched(
      data: list
          .whereType<Map<String, dynamic>>()
          .map(AlertInfo.fromJson)
          .toList(),
      offline: fetched.offline,
      cachedAt: fetched.cachedAt,
    );
  }

  Future<void> acknowledgeAlert(int id) async {
    await _send('POST', '/alerts/$id/acknowledge', body: const {});
  }

  Future<void> resolveAlert(int id, {String? resolutionNote}) async {
    await _send('POST', '/alerts/$id/resolve', body: {
      if (resolutionNote != null && resolutionNote.trim().isNotEmpty)
        'resolution_note': resolutionNote.trim(),
    });
  }

  Future<Fetched<List<ChatConversation>>> conversations() async {
    final fetched = await _getCached('/conversations');
    final list = fetched.data is List ? fetched.data as List : const [];
    return Fetched(
      data: list
          .whereType<Map<String, dynamic>>()
          .map(ChatConversation.fromJson)
          .toList(),
      offline: fetched.offline,
      cachedAt: fetched.cachedAt,
    );
  }

  Future<List<ChatMessage>> messages(int conversationId,
      {int limit = 50}) async {
    final fetched = await _getCached(
        '/conversations/$conversationId/messages?limit=$limit');
    final list = fetched.data is List ? fetched.data as List : const [];
    return list
        .whereType<Map<String, dynamic>>()
        .map(ChatMessage.fromJson)
        .toList();
  }

  Future<ChatMessage> sendMessage(int conversationId, String body,
      {String? clientMessageId, int? replyToId}) async {
    final response = await _send(
      'POST',
      '/conversations/$conversationId/messages',
      body: {
        'body': body,
        if (clientMessageId != null) 'client_msg_id': clientMessageId,
        if (replyToId != null) 'reply_to_id': replyToId,
      },
    );
    return ChatMessage.fromJson(_asMap(response));
  }

  Future<Fetched<List<ChatContact>>> chatContacts() async {
    final fetched = await _getCached('/chat/contacts');
    final list = fetched.data is List ? fetched.data as List : const [];
    return Fetched(
      data: list
          .whereType<Map<String, dynamic>>()
          .map(ChatContact.fromJson)
          .toList(),
      offline: fetched.offline,
      cachedAt: fetched.cachedAt,
    );
  }

  Future<ChatConversation> createConversation({
    String type = 'direct',
    String? name,
    String? description,
    int? farmId,
    List<int> participantUserIds = const [],
  }) async {
    final response = await _send('POST', '/conversations', body: {
      'type': type,
      if (name != null && name.trim().isNotEmpty) 'name': name.trim(),
      if (description != null && description.trim().isNotEmpty)
        'description': description.trim(),
      if (farmId != null) 'farm_id': farmId,
      'participant_user_ids': participantUserIds,
    });
    return ChatConversation.fromJson(_asMap(response));
  }

  Future<ChatConversation> updateConversation(int conversationId,
      {String? name, String? description}) async {
    final response = await _send('PATCH', '/conversations/$conversationId',
        body: {
          if (name != null) 'name': name.trim(),
          if (description != null) 'description': description.trim(),
        });
    return ChatConversation.fromJson(_asMap(response));
  }

  Future<ChatConversation> addParticipant(
      int conversationId, int userId) async {
    final response = await _send(
        'POST', '/conversations/$conversationId/participants',
        body: {'user_id': userId});
    return ChatConversation.fromJson(_asMap(response));
  }

  Future<void> removeParticipant(int conversationId, int userId) async {
    await _send('DELETE',
        '/conversations/$conversationId/participants/$userId');
  }

  Future<ChatConversation> updateConversationState(int conversationId,
      {bool? muted, bool? pinned, bool? archived}) async {
    final response = await _send(
        'PUT', '/conversations/$conversationId/state',
        body: {
          if (muted != null) 'muted': muted,
          if (pinned != null) 'pinned': pinned,
          if (archived != null) 'archived': archived,
        });
    return ChatConversation.fromJson(_asMap(response));
  }

  Future<ChatMessage> editMessage(
      int conversationId, int messageId, String body) async {
    final response = await _send(
        'PATCH', '/conversations/$conversationId/messages/$messageId',
        body: {'body': body});
    return ChatMessage.fromJson(_asMap(response));
  }

  Future<void> deleteMessage(int conversationId, int messageId) async {
    await _send(
        'DELETE', '/conversations/$conversationId/messages/$messageId');
  }

  Future<List<ChatReaction>> toggleReaction(
      int conversationId, int messageId, String emoji) async {
    final response = await _send(
        'POST', '/conversations/$conversationId/messages/$messageId/reactions',
        body: {'emoji': emoji});
    final list = _asMap(response)['reactions'];
    return list is List
        ? list
            .whereType<Map>()
            .map((r) => ChatReaction.fromJson(r.cast<String, dynamic>()))
            .toList()
        : const [];
  }

  Future<bool> toggleStar(int conversationId, int messageId) async {
    final response = await _send(
        'POST', '/conversations/$conversationId/messages/$messageId/star');
    return _asMap(response)['starred'] == true;
  }

  Future<bool> togglePin(int conversationId, int messageId) async {
    final response = await _send(
        'POST', '/conversations/$conversationId/messages/$messageId/pin');
    return _asMap(response)['pinned'] == true;
  }

  Future<IceConfig> iceConfig() async =>
      IceConfig.fromJson(_asMap(await _send('GET', '/chat/ice-config')));

  Future<CallSession> startCall(int conversationId, {String kind = 'audio'}) async {
    final response = await _send(
        'POST', '/conversations/$conversationId/calls',
        body: {'kind': kind});
    return CallSession.fromJson(_asMap(response));
  }

  Future<List<CallSession>> conversationCalls(int conversationId) async {
    final response =
        await _send('GET', '/conversations/$conversationId/calls?limit=20');
    final list = response is List ? response : const [];
    return list
        .whereType<Map>()
        .map((c) => CallSession.fromJson(c.cast<String, dynamic>()))
        .toList();
  }

  Future<CallSession> getCall(int callId) async =>
      CallSession.fromJson(_asMap(await _send('GET', '/calls/$callId')));

  Future<CallSession> acceptCall(int callId) async =>
      CallSession.fromJson(
          _asMap(await _send('POST', '/calls/$callId/accept', body: const {})));

  Future<CallSession> declineCall(int callId) async =>
      CallSession.fromJson(
          _asMap(await _send('POST', '/calls/$callId/decline', body: const {})));

  Future<CallSession> endCall(int callId) async =>
      CallSession.fromJson(
          _asMap(await _send('POST', '/calls/$callId/end', body: const {})));

  // ------------------------------------------------------ notifications/push

  Future<Fetched<({List<NotificationItem> items, int unread})>>
      notifications({bool unreadOnly = false}) async {
    final fetched = await _getCached(
        '/notifications?limit=100${unreadOnly ? '&unread_only=true' : ''}');
    final map = fetched.data is Map
        ? (fetched.data as Map).cast<String, dynamic>()
        : <String, dynamic>{};
    final raw = map['items'];
    return Fetched(
      data: (
        items: raw is List
            ? raw
                .whereType<Map>()
                .map((n) => NotificationItem.fromJson(n.cast<String, dynamic>()))
                .toList()
            : <NotificationItem>[],
        unread: asInt(map['unread']) ??
            (raw is List ? raw.length : 0),
      ),
      offline: fetched.offline,
      cachedAt: fetched.cachedAt,
    );
  }

  Future<void> markNotificationRead(int notificationId) async {
    await _send(
        'POST', '/notifications/$notificationId/read', body: const {});
  }

  Future<void> markAllNotificationsRead() async {
    await _send('POST', '/notifications/read-all', body: const {});
  }

  Future<NotificationPrefs> notificationPrefs() async =>
      NotificationPrefs.fromJson(
          _asMap(await _send('GET', '/notifications/preferences')));

  Future<NotificationPrefs> updateNotificationPrefs(
          NotificationPrefs prefs) async =>
      NotificationPrefs.fromJson(_asMap(await _send(
          'PUT', '/notifications/preferences',
          body: prefs.toJson())));

  Future<PushConfigInfo> pushConfig() async =>
      PushConfigInfo.fromJson(_asMap(await _send('GET', '/push/config')));

  Future<List<PushDeviceInfo>> pushDevices() async {
    final map = _asMap(await _send('GET', '/push/devices'));
    final items = map['items'];
    return items is List
        ? items
            .whereType<Map>()
            .map((d) => PushDeviceInfo.fromJson(d.cast<String, dynamic>()))
            .toList()
        : const [];
  }

  Future<PushDeviceInfo> registerPushDevice({
    required String platform,
    required String token,
    String? p256dh,
    String? authSecret,
    String? deviceName,
    String? locale,
    String? timezone,
  }) async {
    final response = await _send('POST', '/push/devices', body: {
      'platform': platform,
      'token': token,
      if (p256dh != null) 'p256dh': p256dh,
      if (authSecret != null) 'auth': authSecret,
      if (deviceName != null) 'device_name': deviceName,
      if (locale != null) 'locale': locale,
      if (timezone != null) 'timezone': timezone,
    });
    return PushDeviceInfo.fromJson(_asMap(response));
  }

  Future<void> revokePushDevice(int deviceId) async {
    await _send('DELETE', '/push/devices/$deviceId');
  }

  // --------------------------------------------------------------- field ops

  Future<Fetched<List<TrustTask>>> tasks({String? status}) async {
    final fetched = await _getCached(
        '/tasks${status != null && status.isNotEmpty ? '?status=$status' : ''}');
    final list = fetched.data is List ? fetched.data as List : const [];
    return Fetched(
      data: list
          .whereType<Map>()
          .map((t) => TrustTask.fromJson(t.cast<String, dynamic>()))
          .toList(),
      offline: fetched.offline,
      cachedAt: fetched.cachedAt,
    );
  }

  Future<TrustTask> createTask({
    required int farmId,
    required String title,
    int? zoneId,
    String? description,
    String priority = 'normal',
    String? dueAt,
  }) async {
    final response = await _send('POST', '/tasks', body: {
      'farm_id': farmId,
      'title': title.trim(),
      if (zoneId != null) 'zone_id': zoneId,
      if (description != null && description.trim().isNotEmpty)
        'description': description.trim(),
      'priority': priority,
      if (dueAt != null) 'due_at': dueAt,
    });
    return TrustTask.fromJson(_asMap(response));
  }

  Future<TrustTask> updateTask(int taskId,
      {String? status, String? priority, String? title}) async {
    final response = await _send('PATCH', '/tasks/$taskId', body: {
      if (status != null) 'status': status,
      if (priority != null) 'priority': priority,
      if (title != null) 'title': title,
    });
    return TrustTask.fromJson(_asMap(response));
  }

  Future<Map<String, dynamic>> addTaskUpdate(int taskId, String body) async {
    final response =
        await _send('POST', '/tasks/$taskId/updates', body: {'body': body});
    return _asMap(response);
  }

  Future<List<Map<String, dynamic>>> taskUpdates(int taskId) async {
    final response = await _send('GET', '/tasks/$taskId/updates');
    return response is List
        ? response.whereType<Map>().map((e) => e.cast<String, dynamic>()).toList()
        : const [];
  }

  Future<Fetched<List<WorkOrder>>> workOrders() async {
    final fetched = await _getCached('/work-orders');
    final list = fetched.data is List ? fetched.data as List : const [];
    return Fetched(
      data: list
          .whereType<Map>()
          .map((w) => WorkOrder.fromJson(w.cast<String, dynamic>()))
          .toList(),
      offline: fetched.offline,
      cachedAt: fetched.cachedAt,
    );
  }

  Future<WorkOrder> createWorkOrder({
    required int farmId,
    String type = 'inspect',
    String? notes,
    String? scheduledFor,
  }) async {
    final response = await _send('POST', '/work-orders', body: {
      'farm_id': farmId,
      'type': type,
      if (notes != null && notes.trim().isNotEmpty) 'notes': notes.trim(),
      if (scheduledFor != null) 'scheduled_for': scheduledFor,
    });
    return WorkOrder.fromJson(_asMap(response));
  }

  Future<WorkOrder> updateWorkOrder(int workOrderId,
      {String? status, String? notes}) async {
    final response = await _send('PATCH', '/work-orders/$workOrderId', body: {
      if (status != null) 'status': status,
      if (notes != null) 'notes': notes,
    });
    return WorkOrder.fromJson(_asMap(response));
  }

  Future<Map<String, dynamic>> platformCustomers() async =>
      _asMap(await _send('GET', '/platform/customers'));

  Future<Map<String, dynamic>> platformStaff() async =>
      _asMap(await _send('GET', '/platform/staff'));

  Future<Map<String, dynamic>> platformFleetHealth() async =>
      _asMap(await _send('GET', '/platform/fleet-health'));

  Future<Map<String, dynamic>> platformPushStatus() async =>
      _asMap(await _send('GET', '/platform/push/status'));

  Future<void> markConversationRead(int conversationId,
      {int? lastMessageId}) async {
    await _send('POST', '/conversations/$conversationId/read', body: {
      if (lastMessageId != null) 'last_message_id': lastMessageId,
    });
  }

  Future<Fetched<List<AssistantThread>>> assistantThreads() async {
    final fetched = await _getCached('/assistant/threads');
    final list = fetched.data is List ? fetched.data as List : const [];
    return Fetched(
      data: list
          .whereType<Map<String, dynamic>>()
          .map(AssistantThread.fromJson)
          .toList(),
      offline: fetched.offline,
      cachedAt: fetched.cachedAt,
    );
  }

  Future<AssistantThread> createAssistantThread(
      {String? title, List<int> farmIds = const [], List<int> zoneIds = const []}) async {
    final response = await _send('POST', '/assistant/threads', body: {
      if (title != null && title.trim().isNotEmpty) 'title': title.trim(),
      'farm_ids': farmIds,
      'zone_ids': zoneIds,
    });
    return AssistantThread.fromJson(_asMap(response));
  }

  Future<List<AssistantMessage>> assistantMessages(int threadId) async {
    final fetched =
        await _getCached('/assistant/threads/$threadId/messages?limit=100');
    final list = fetched.data is List ? fetched.data as List : const [];
    return list
        .whereType<Map<String, dynamic>>()
        .map(AssistantMessage.fromJson)
        .toList();
  }

  Future<AssistantMessage> sendAssistantMessage(
      int threadId, String content) async {
    final response = await _send(
      'POST',
      '/assistant/threads/$threadId/messages',
      body: {'content': content.trim()},
    );
    final map = _asMap(response);
    final reply = map['assistant_message'];
    if (reply is Map<String, dynamic>) {
      return AssistantMessage.fromJson({
        ...reply,
        if (reply['created_at'] == null) 'created_at': map['created_at'],
      });
    }
    throw const ApiFailure('AGRO returned an unexpected response.');
  }

  Future<bool> health() async {
    try {
      final response = await _client
          .get(Uri.parse('$baseUrl/health'))
          .timeout(const Duration(seconds: 4));
      if (response.statusCode != 200) return false;
      final json = jsonDecode(response.body);
      return json is Map && json['ok'] == true;
    } catch (_) {
      return false;
    }
  }

  // ---------------------------------------------------------------- helpers

  Future<Fetched<dynamic>> _getCached(String path) async {
    final prefs = await SharedPreferences.getInstance();
    final key = '$_cachePrefix$path';
    try {
      final response = await _send('GET', path);
      await prefs.setString(key, jsonEncode(response));
      await prefs.setString('$key:time', DateTime.now().toIso8601String());
      return Fetched(data: response);
    } on UnauthorizedFailure {
      rethrow;
    } on ApiFailure {
      final cached = prefs.getString(key);
      if (cached == null) rethrow;
      final cachedAt = DateTime.tryParse(prefs.getString('$key:time') ?? '');
      return Fetched(
          data: jsonDecode(cached), offline: true, cachedAt: cachedAt);
    }
  }

  /// Adds the bearer token when present; on a 401 it tries a single refresh
  /// rotation and replays the request once.
  Future<dynamic> _send(
    String method,
    String path, {
    Map<String, dynamic>? body,
    bool authenticated = true,
  }) async {
    try {
      return await _sendOnce(method, path,
          body: body, authenticated: authenticated);
    } on UnauthorizedFailure {
      if (!authenticated ||
          _refreshToken == null ||
          path == '/auth/refresh' ||
          path == '/auth/login') {
        rethrow;
      }
      final refreshed = await _refreshSession();
      if (!refreshed) rethrow;
      return _sendOnce(method, path, body: body, authenticated: true);
    }
  }

  Future<bool> _refreshSession() {
    final existing = _refreshFuture;
    if (existing != null) return existing;
    final future = _doRefresh();
    _refreshFuture = future;
    return future.whenComplete(() {
      if (identical(_refreshFuture, future)) _refreshFuture = null;
    });
  }

  Future<bool> _doRefresh() async {
    final refresh = _refreshToken;
    if (refresh == null || refresh.isEmpty) return false;
    try {
      final response = await _client
          .post(
            Uri.parse('$baseUrl/auth/refresh'),
            headers: const <String, String>{
              'Accept': 'application/json',
              'Content-Type': 'application/json',
            },
            body: jsonEncode({'refresh_token': refresh}),
          )
          .timeout(const Duration(seconds: 10));
      if (response.statusCode < 200 || response.statusCode >= 300) {
        return false;
      }
      final map = _asMap(jsonDecode(response.body));
      final token = map['token'];
      if (token is! String || token.isEmpty) return false;
      _token = token;
      await _writeToken(token);
      final nextRefresh = map['refresh_token'];
      if (nextRefresh is String && nextRefresh.isNotEmpty) {
        _refreshToken = nextRefresh;
        await _writeRefreshToken(nextRefresh);
      }
      final rawUser = map['user'];
      if (rawUser is Map<String, dynamic>) {
        final user = UserProfile.fromJson(rawUser);
        await _saveUser(user);
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  Future<dynamic> _sendOnce(
    String method,
    String path, {
    Map<String, dynamic>? body,
    bool authenticated = true,
  }) async {
    final uri = Uri.parse('$baseUrl$path');
    final headers = <String, String>{
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      if (authenticated && _token != null) 'Authorization': 'Bearer $_token',
    };

    try {
      final http.Response response;
      switch (method) {
        case 'POST':
          response = await _client
              .post(uri, headers: headers, body: jsonEncode(body ?? const {}))
              .timeout(const Duration(seconds: 10));
          break;
        case 'PATCH':
          response = await _client
              .patch(uri, headers: headers, body: jsonEncode(body ?? const {}))
              .timeout(const Duration(seconds: 10));
          break;
        case 'PUT':
          response = await _client
              .put(uri, headers: headers, body: jsonEncode(body ?? const {}))
              .timeout(const Duration(seconds: 10));
          break;
        case 'DELETE':
          response = await _client
              .delete(uri,
                  headers: headers,
                  body: body == null ? null : jsonEncode(body))
              .timeout(const Duration(seconds: 10));
          break;
        default:
          response = await _client
              .get(uri, headers: headers)
              .timeout(const Duration(seconds: 10));
      }

      if (response.statusCode == 401) throw const UnauthorizedFailure();

      if (response.statusCode < 200 || response.statusCode >= 300) {
        var message =
            'The server could not complete this request (${response.statusCode}).';
        try {
          final decoded = jsonDecode(response.body);
          if (decoded is Map && decoded['detail'] is String) {
            message = decoded['detail'] as String;
          }
        } catch (_) {
          // Keep the friendly fallback.
        }
        throw ApiFailure(message, statusCode: response.statusCode);
      }

      if (response.body.trim().isEmpty) return null;
      return jsonDecode(response.body);
    } on TimeoutException {
      throw const ApiFailure(
          'The farm server took too long to respond. Check your connection.');
    } on UnauthorizedFailure {
      rethrow;
    } on ApiFailure {
      rethrow;
    } catch (_) {
      throw const ApiFailure(
          'Cannot reach the TrustFarm server. Showing the last known state when possible.');
    }
  }

  Map<String, dynamic> _asMap(dynamic value) {
    if (value is Map<String, dynamic>) return value;
    if (value is Map) return value.cast<String, dynamic>();
    throw const ApiFailure('The server returned an unexpected response.');
  }

  Future<String?> _readToken() async {
    try {
      return await _secure.read(key: _tokenKey);
    } catch (_) {
      final prefs = await SharedPreferences.getInstance();
      return prefs.getString('secure_fallback:$_tokenKey');
    }
  }

  Future<void> _writeToken(String token) async {
    try {
      await _secure.write(key: _tokenKey, value: token);
    } catch (_) {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString('secure_fallback:$_tokenKey', token);
    }
  }

  Future<void> _deleteToken() async {
    try {
      await _secure.delete(key: _tokenKey);
    } catch (_) {
      // Fallback storage is cleared below.
    }
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('secure_fallback:$_tokenKey');
  }

  Future<String?> _readRefreshToken() async {
    try {
      return await _secure.read(key: _refreshKey);
    } catch (_) {
      final prefs = await SharedPreferences.getInstance();
      return prefs.getString('secure_fallback:$_refreshKey');
    }
  }

  Future<void> _writeRefreshToken(String token) async {
    try {
      await _secure.write(key: _refreshKey, value: token);
    } catch (_) {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString('secure_fallback:$_refreshKey', token);
    }
  }

  Future<void> _deleteRefreshToken() async {
    try {
      await _secure.delete(key: _refreshKey);
    } catch (_) {
      // Fallback storage is cleared below.
    }
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove('secure_fallback:$_refreshKey');
  }

  Future<void> _saveUser(UserProfile user) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_userKey, jsonEncode(user.toJson()));
    _user = user;
  }

  void dispose() => _client.close();
}
