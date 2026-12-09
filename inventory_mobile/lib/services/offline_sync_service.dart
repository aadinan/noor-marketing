import 'dart:convert';
import 'package:flutter/foundation.dart';
import 'db_helper.dart';
import 'api_service.dart';

class OfflineSyncService {
  static bool _isSyncing = false;

  final ApiService _apiService;
  final OfflineSyncStore _store;

  OfflineSyncService({
    ApiService? apiService,
    OfflineSyncStore? store,
  })  : _apiService = apiService ?? ApiService(),
        _store = store ?? DatabaseHelper.instance;

  static bool _isPermanentClientError(int statusCode) {
    return statusCode >= 400 && statusCode < 500 && statusCode != 408 && statusCode != 429;
  }

  /// Extracts a product list from the backend envelope `{ products: [...] }` or `{ data: [...] }` or bare `List`.
  static List<dynamic>? parseProductsEnvelope(dynamic decoded) {
    if (decoded is List) return decoded;
    if (decoded is Map) {
      if (decoded['products'] is List) return decoded['products'] as List<dynamic>;
      if (decoded['data'] is List) return decoded['data'] as List<dynamic>;
    }
    return null;
  }

  /// Extracts a retailer list from `{ retailers: [...] }` or `{ data: [...] }` or bare `List`.
  static List<dynamic>? parseRetailersEnvelope(dynamic decoded) {
    if (decoded is List) return decoded;
    if (decoded is Map) {
      if (decoded['retailers'] is List) return decoded['retailers'] as List<dynamic>;
      if (decoded['data'] is List) return decoded['data'] as List<dynamic>;
    }
    return null;
  }

  Future<void> syncAllData() async {
    if (_isSyncing) return;
    _isSyncing = true;

    try {
      // 1. Sync Collections with deterministic clientSyncId + Idempotency-Key header
      final collections = await _store.getOfflineCollections();
      for (final col in collections) {
        final rowId = col['id'] as int?;
        if (rowId == null) continue;
        try {
          final syncId = (col['clientSyncId'] as String?)?.isNotEmpty == true
              ? col['clientSyncId'] as String
              : DatabaseHelper.generateUuid();

          final res = await _apiService.postRequest(
            '/collections',
            {
              'clientSyncId': syncId,
              'clientType': 'Shop',
              'clientId': col['retailerId'],
              'retailerId': col['retailerId'],
              'amount': col['amount'],
              'mode': col['mode'],
              'refNum': col['reference'] ?? '',
              'reference': col['reference'] ?? '',
              'isOffline': true,
            },
            headers: {'Idempotency-Key': syncId},
          );

          if (res.statusCode == 200 || res.statusCode == 201) {
            await _store.clearOfflineQueue('offline_collections', rowId);
          } else {
            await _store.markOfflineSyncFailure(
              'offline_collections',
              rowId,
              error: 'HTTP ${res.statusCode}: ${res.body}',
              permanent: _isPermanentClientError(res.statusCode),
            );
          }
        } catch (e) {
          await _store.markOfflineSyncFailure(
            'offline_collections',
            rowId,
            error: e.toString(),
            permanent: false,
          );
          debugPrint('Failed to sync collection $rowId: $e');
        }
      }

      // 2. Sync Orders with deterministic clientSyncId + Idempotency-Key header
      final orders = await _store.getOfflineOrders();
      for (final ord in orders) {
        final rowId = ord['id'] as int?;
        if (rowId == null) continue;
        try {
          final syncId = (ord['clientSyncId'] as String?)?.isNotEmpty == true
              ? ord['clientSyncId'] as String
              : DatabaseHelper.generateUuid();

          List<Map<String, dynamic>> normalizedItems = [];
          try {
            final decoded = jsonDecode(ord['itemsJson'] as String);
            List<dynamic> rawItems = [];
            if (decoded is Map && decoded['items'] is List) {
              rawItems = decoded['items'] as List<dynamic>;
            } else if (decoded is List) {
              rawItems = decoded;
            }

            normalizedItems = rawItems
                .whereType<Map>()
                .map((item) => {
                      'product': (item['product'] ?? item['id'])?.toString(),
                      'quantity': item['quantity'] ?? 1,
                    })
                .where((item) {
                  final prodId = item['product'] as String?;
                  // Reject legacy synthetic quick-* IDs so they don't poison-loop
                  return prodId != null && prodId.isNotEmpty && !prodId.startsWith('quick-');
                })
                .toList();
          } catch (_) {}

          if (normalizedItems.isEmpty) {
            await _store.markOfflineSyncFailure(
              'offline_orders',
              rowId,
              error: 'Order contains no valid catalog product IDs',
              permanent: true,
            );
            continue;
          }

          final payload = <String, dynamic>{
            'clientSyncId': syncId,
            'retailerId': ord['retailerId'],
            'items': normalizedItems,
            'totalValue': ord['totalValue'],
          };

          final res = await _apiService.postRequest(
            '/orders',
            payload,
            headers: {'Idempotency-Key': syncId},
          );

          if (res.statusCode == 200 || res.statusCode == 201) {
            await _store.clearOfflineQueue('offline_orders', rowId);
          } else {
            await _store.markOfflineSyncFailure(
              'offline_orders',
              rowId,
              error: 'HTTP ${res.statusCode}: ${res.body}',
              permanent: _isPermanentClientError(res.statusCode),
            );
          }
        } catch (e) {
          await _store.markOfflineSyncFailure(
            'offline_orders',
            rowId,
            error: e.toString(),
            permanent: false,
          );
          debugPrint('Failed to sync order $rowId: $e');
        }
      }

      // 3. Pull ALL paginated products safely (never wipe cache on partial/invalid responses)
      await _pullAllProducts();

      // 4. Pull latest retailers safely
      await _pullRetailers();
    } finally {
      _isSyncing = false;
    }
  }

  Future<void> _pullAllProducts() async {
    try {
      final List<dynamic> allProducts = [];
      int page = 1;
      int totalPages = 1;
      const int limit = 100;

      while (page <= totalPages) {
        final res = await _apiService.getRequest('/products?page=$page&limit=$limit');
        if (res.statusCode != 200) {
          // Abort without wiping existing local catalog
          return;
        }
        final decoded = jsonDecode(res.body);
        final pageItems = parseProductsEnvelope(decoded);
        if (pageItems == null) {
          // Unexpected envelope shape: refuse to wipe local catalog
          return;
        }
        allProducts.addAll(pageItems);

        if (decoded is Map && decoded['pages'] is num) {
          totalPages = (decoded['pages'] as num).toInt();
          if (totalPages < 1) totalPages = 1;
        } else {
          break;
        }
        page += 1;
      }

      await _store.syncProducts(allProducts);
    } catch (e) {
      debugPrint('Failed to pull product catalog (local cache preserved): $e');
    }
  }

  Future<void> _pullRetailers() async {
    try {
      final retailersRes = await _apiService.getRequest('/retailers');
      if (retailersRes.statusCode != 200) return;

      final decoded = jsonDecode(retailersRes.body);
      final list = parseRetailersEnvelope(decoded);
      if (list == null) return;

      await _store.syncRetailers(list);
    } catch (e) {
      debugPrint('Failed to pull retailers (local cache preserved): $e');
    }
  }
}
