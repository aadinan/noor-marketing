// lib/services/api_service.dart
//
// Shared HTTP client with 15s request timeout, Idempotency-Key support,
// and global 401 session-invalidation handling.

import 'dart:convert';
import 'package:http/http.dart' as http;
import '../config/app_config.dart';
import 'secure_token_store.dart';

class ApiService {
  static String get baseUrl => AppConfig.apiBaseUrl;
  static final http.Client _sharedClient = http.Client();
  static const Duration defaultTimeout = Duration(seconds: 15);

  final http.Client _client;
  final SecureTokenStore _tokenStore;
  final Duration _timeout;

  ApiService({
    http.Client? client,
    SecureTokenStore? tokenStore,
    Duration? timeout,
  })  : _client = client ?? _sharedClient,
        _tokenStore = tokenStore ?? SecureTokenStore.instance,
        _timeout = timeout ?? defaultTimeout;

  Future<String?> _readToken() async {
    return _tokenStore.readToken();
  }

  Future<Map<String, String>> _getHeaders({Map<String, String>? extraHeaders}) async {
    final token = await _readToken();
    return {
      'Content-Type': 'application/json',
      if (token != null) 'Authorization': 'Bearer $token',
      if (extraHeaders != null) ...extraHeaders,
    };
  }

  Future<http.Response> _handleResponse(String endpoint, http.Response response) async {
    if (response.statusCode == 401 && !endpoint.contains('/auth/login')) {
      await _tokenStore.clearSession();
    }
    return response;
  }

  Future<http.Response> getRequest(String endpoint, {Map<String, String>? headers}) async {
    final mergedHeaders = await _getHeaders(extraHeaders: headers);
    final response = await _client
        .get(Uri.parse('$baseUrl$endpoint'), headers: mergedHeaders)
        .timeout(_timeout);
    return _handleResponse(endpoint, response);
  }

  Future<http.Response> postRequest(
    String endpoint,
    Map<String, dynamic> data, {
    Map<String, String>? headers,
  }) async {
    final mergedHeaders = await _getHeaders(extraHeaders: headers);
    final response = await _client
        .post(
          Uri.parse('$baseUrl$endpoint'),
          headers: mergedHeaders,
          body: jsonEncode(data),
        )
        .timeout(_timeout);
    return _handleResponse(endpoint, response);
  }

  Future<http.Response> putRequest(
    String endpoint,
    Map<String, dynamic> data, {
    Map<String, String>? headers,
  }) async {
    final mergedHeaders = await _getHeaders(extraHeaders: headers);
    final response = await _client
        .put(
          Uri.parse('$baseUrl$endpoint'),
          headers: mergedHeaders,
          body: jsonEncode(data),
        )
        .timeout(_timeout);
    return _handleResponse(endpoint, response);
  }

  Future<http.Response> patchRequest(
    String endpoint,
    Map<String, dynamic> body, {
    Map<String, String>? headers,
  }) async {
    final mergedHeaders = await _getHeaders(extraHeaders: headers);
    final response = await _client
        .patch(
          Uri.parse('$baseUrl$endpoint'),
          headers: mergedHeaders,
          body: jsonEncode(body),
        )
        .timeout(_timeout);
    return _handleResponse(endpoint, response);
  }
}
