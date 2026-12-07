// lib/services/secure_token_store.dart
//
// Abstracts session token persistence behind a single storage boundary so
// production builds can swap in Android Keystore / iOS Keychain (flutter_secure_storage)
// without changing AuthService or ApiService.

import 'dart:convert';
import 'dart:io';
import 'package:path_provider/path_provider.dart';

class SecureTokenStore {
  static final SecureTokenStore instance = SecureTokenStore._();
  SecureTokenStore._();

  Map<String, String>? _memoryCache;

  Future<File> _sessionFile() async {
    final dir = await getApplicationSupportDirectory();
    return File('${dir.path}/.noor_session.dat');
  }

  Future<void> writeSession({
    required String token,
    required String role,
    required String name,
  }) async {
    final payload = {'token': token, 'role': role, 'name': name};
    _memoryCache = payload;
    final encoded = base64Url.encode(utf8.encode(jsonEncode(payload)));
    final file = await _sessionFile();
    await file.writeAsString(encoded, flush: true);
  }

  Future<Map<String, String>?> readSession() async {
    if (_memoryCache != null) return _memoryCache;
    try {
      final file = await _sessionFile();
      if (!await file.exists()) return null;
      final raw = await file.readAsString();
      final decodedJson = utf8.decode(base64Url.decode(raw.trim()));
      final data = jsonDecode(decodedJson) as Map<String, dynamic>;
      _memoryCache = {
        'token': data['token'] as String,
        'role': data['role'] as String,
        'name': data['name'] as String,
      };
      return _memoryCache;
    } catch (_) {
      return null;
    }
  }

  Future<String?> readToken() async {
    final session = await readSession();
    return session?['token'];
  }

  Future<void> clearSession() async {
    _memoryCache = null;
    try {
      final file = await _sessionFile();
      if (await file.exists()) await file.delete();
    } catch (_) {}
  }
}
