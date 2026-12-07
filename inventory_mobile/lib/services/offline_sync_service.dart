import 'dart:convert';
import 'package:flutter/material.dart';
import 'db_helper.dart';
import 'api_service.dart';

class OfflineSyncService {
  final ApiService _apiService = ApiService();

  Future<void> syncAllData() async {
    // 1. Sync Collections with deterministic clientSyncId idempotency
    final collections = await DatabaseHelper.instance.getOfflineCollections();
    for (var col in collections) {
      try {
        final syncId = (col['clientSyncId'] as String?)?.isNotEmpty == true
            ? col['clientSyncId'] as String
            : DatabaseHelper.generateUuid();

        final res = await _apiService.postRequest('/collections', {
          'clientSyncId': syncId,
          'clientType': 'Shop',
          'clientId': col['retailerId'],
          'retailerId': col['retailerId'],
          'amount': col['amount'],
          'mode': col['mode'],
          'refNum': col['reference'] ?? '',
          'reference': col['reference'] ?? '',
          'isOffline': true,
        });
        if (res.statusCode == 200 || res.statusCode == 201) {
          // Safe idempotent removal (backend returns 200 duplicate:true on retry)
          await DatabaseHelper.instance.clearOfflineQueue('offline_collections', col['id']);
        }
      } catch (e) {
        debugPrint("Failed to sync collection ${col['id']}: $e");
      }
    }

    // 2. Sync Orders with deterministic clientSyncId idempotency & properly decoded items list
    final orders = await DatabaseHelper.instance.getOfflineOrders();
    for (var ord in orders) {
      try {
        final syncId = (ord['clientSyncId'] as String?)?.isNotEmpty == true
            ? ord['clientSyncId'] as String
            : DatabaseHelper.generateUuid();

        List<Map<String, dynamic>> normalizedItems = [];
        String? managerPin;
        try {
          final decoded = jsonDecode(ord['itemsJson']);
          List<dynamic> rawItems = [];
          if (decoded is Map) {
            if (decoded['items'] is List) {
              rawItems = decoded['items'] as List<dynamic>;
            }
            managerPin = decoded['managerPin']?.toString();
          } else if (decoded is List) {
            rawItems = decoded;
          }

          normalizedItems = rawItems
              .whereType<Map>()
              .map((item) => {
                    'product': item['product'] ?? item['id'],
                    'quantity': item['quantity'] ?? 1,
                  })
              .where((item) => item['product'] != null)
              .toList();
        } catch (_) {}

        final payload = <String, dynamic>{
          'clientSyncId': syncId,
          'retailerId': ord['retailerId'],
          'items': normalizedItems,
          'totalValue': ord['totalValue'],
        };
        if (managerPin != null && managerPin.isNotEmpty) {
          payload['managerPin'] = managerPin;
          payload['bypassCode'] = managerPin;
        }

        final res = await _apiService.postRequest('/orders', payload);
        if (res.statusCode == 200 || res.statusCode == 201) {
          await DatabaseHelper.instance.clearOfflineQueue('offline_orders', ord['id']);
        }
      } catch (e) {
        debugPrint("Failed to sync order ${ord['id']}: $e");
      }
    }

    // 3. Pull latest Catalog & Retailers down to SQLite
    try {
      final productsRes = await _apiService.getRequest('/products');
      if (productsRes.statusCode == 200) {
        final decoded = jsonDecode(productsRes.body);
        final list = (decoded is Map && decoded['data'] != null) ? decoded['data'] : (decoded is List ? decoded : []);
        if (list is List) {
          await DatabaseHelper.instance.syncProducts(list);
        }
      }

      final retailersRes = await _apiService.getRequest('/retailers');
      if (retailersRes.statusCode == 200) {
        final decoded = jsonDecode(retailersRes.body);
        final list = (decoded is Map && decoded['data'] != null) ? decoded['data'] : (decoded is List ? decoded : []);
        if (list is List) {
          await DatabaseHelper.instance.syncRetailers(list);
        }
      }
    } catch (e) {
      debugPrint("Failed to pull latest DB mappings down: $e");
    }
  }
}
