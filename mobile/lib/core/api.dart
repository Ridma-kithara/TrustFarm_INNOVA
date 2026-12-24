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
      {String? clientMessageId}) async {
    final response = await _send(
      'POST',
      '/conversations/$conversationId/messages',
      body: {
        'body': body,
        if (clientMessageId != null) 'client_msg_id': clientMessageId,
      },
    );
    return ChatMessage.fromJson(_asMap(response));
  }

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
      if (method == 'POST') {
        response = await _client
            .post(uri, headers: headers, body: jsonEncode(body ?? const {}))
            .timeout(const Duration(seconds: 10));
      } else {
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
