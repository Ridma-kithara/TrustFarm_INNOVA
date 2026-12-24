import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:trustfarm_mobile/core/api.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    FlutterSecureStorage.setMockInitialValues({});
  });

  test('login sends optional MFA code and refreshes rotated tokens once on 401',
      () async {
    final calls = <String>[];
    var meCalls = 0;
    final client = MockClient((request) async {
      calls.add('${request.method} ${request.url.path}');
      if (request.url.path == '/auth/login') {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body['mfa_code'], '123456');
        return http.Response(
          jsonEncode({
            'token': 'access-1',
            'refresh_token': 'refresh-1',
            'user': {
              'id': 7,
              'email': 'owner@farm.lk',
              'name': 'Farm Owner',
              'membership_role': 'owner',
            },
          }),
          200,
        );
      }
      if (request.url.path == '/me') {
        meCalls++;
        if (meCalls == 1) return http.Response('{"detail":"expired"}', 401);
        expect(request.headers['Authorization'], 'Bearer access-2');
        return http.Response(
          jsonEncode({
            'id': 7,
            'email': 'owner@farm.lk',
            'name': 'Farm Owner',
            'membership_role': 'owner',
          }),
          200,
        );
      }
      if (request.url.path == '/auth/refresh') {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body['refresh_token'], 'refresh-1');
        return http.Response(
          jsonEncode({
            'token': 'access-2',
            'refresh_token': 'refresh-2',
            'user': {
              'id': 7,
              'email': 'owner@farm.lk',
              'name': 'Farm Owner',
              'membership_role': 'owner',
            },
          }),
          200,
        );
      }
      if (request.url.path == '/auth/logout') {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        expect(body['refresh_token'], 'refresh-2');
        return http.Response('{"ok":true}', 200);
      }
      return http.Response('{}', 404);
    });

    final api = TrustFarmApi(baseUrl: 'http://test', client: client);
    final user = await api.login('owner@farm.lk', 'secret', mfaCode: '123456');
    expect(user.role, 'owner');
    expect(api.hasToken, isTrue);

    final me = await api.me();
    expect(me.email, 'owner@farm.lk');
    expect(
      calls,
      containsAllInOrder([
        'POST /auth/login',
        'GET /me',
        'POST /auth/refresh',
        'GET /me',
      ]),
    );

    await api.logout();
    expect(calls.last, 'POST /auth/logout');
    expect(api.hasToken, isFalse);
    api.dispose();
  });
}
