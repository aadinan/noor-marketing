// lib/services/api_service.dart
//
// Token is read from the app documents directory file written by AuthService.
// flutter_secure_storage removed — see auth_service.dart for full explanation.

import 'dart:convert';
import 'package:http/http.dart' as http;
import '../config/app_config.dart';
import 'secure_token_store.dart';

class ApiService {
  static String get baseUrl => AppConfig.apiBaseUrl;
  final http.Client _client = http.Client();
  final SecureTokenStore _tokenStore = SecureTokenStore.instance;

  Future<String?> _readToken() async {
    return _tokenStore.readToken();
  }

  Future<Map<String, String>> _getHeaders() async {
    final token = await _readToken();
    return {
      'Content-Type': 'application/json',
      if (token != null) 'Authorization': 'Bearer $token',
    };
  }

  Future<http.Response> getRequest(String endpoint) async {
    final headers = await _getHeaders();
    return _client.get(Uri.parse('$baseUrl$endpoint'), headers: headers);
  }

  Future<http.Response> postRequest(String endpoint, Map<String, dynamic> data) async {
    final headers = await _getHeaders();
    return _client.post(
      Uri.parse('$baseUrl$endpoint'),
      headers: headers,
      body: jsonEncode(data),
    );
  }

  Future<http.Response> putRequest(String endpoint, Map<String, dynamic> data) async {
    final headers = await _getHeaders();
    return _client.put(
      Uri.parse('$baseUrl$endpoint'),
      headers: headers,
      body: jsonEncode(data),
    );
  }

  Future<http.Response> patchRequest(String endpoint, Map<String, dynamic> body) async {
    final headers = await _getHeaders();
    return _client.patch(
      Uri.parse('$baseUrl$endpoint'),
      headers: headers,
      body: jsonEncode(body),
    );
  }
}
