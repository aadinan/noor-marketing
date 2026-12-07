// lib/config/app_config.dart
//
// Centralized runtime configuration injected via --dart-define=API_URL=...
// Defaults to Android emulator host alias targeting unified port 3000 server.

class AppConfig {
  static const String apiBaseUrl = String.fromEnvironment(
    'API_URL',
    defaultValue: 'http://10.0.2.2:3000/api',
  );

  static const bool isProduction = bool.fromEnvironment('dart.vm.product');

  static void validate() {
    if (isProduction && !apiBaseUrl.startsWith('https://')) {
      throw StateError('Production builds must supply an HTTPS API_URL via --dart-define=API_URL=...');
    }
  }
}
