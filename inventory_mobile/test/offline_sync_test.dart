import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:inventory_mobile/models/retailer.dart';
import 'package:inventory_mobile/services/api_service.dart';
import 'package:inventory_mobile/services/db_helper.dart';
import 'package:inventory_mobile/services/offline_sync_service.dart';

class InMemoryOfflineSyncStore implements OfflineSyncStore {
  List<Map<String, dynamic>> orders = [];
  List<Map<String, dynamic>> collections = [];
  List<dynamic> cachedProducts = [];
  List<dynamic> cachedRetailers = [];
  final List<Map<String, dynamic>> failureLog = [];

  @override
  Future<List<Map<String, dynamic>>> getOfflineOrders() async =>
      orders.where((o) => o['syncStatus'] != 'FAILED_PERMANENT').toList();

  @override
  Future<List<Map<String, dynamic>>> getOfflineCollections() async =>
      collections.where((c) => c['syncStatus'] != 'FAILED_PERMANENT').toList();

  @override
  Future<void> clearOfflineQueue(String table, int id) async {
    if (table == 'offline_orders') {
      orders.removeWhere((o) => o['id'] == id);
    } else if (table == 'offline_collections') {
      collections.removeWhere((c) => c['id'] == id);
    }
  }

  @override
  Future<void> markOfflineSyncFailure(
    String table,
    int id, {
    required String error,
    required bool permanent,
  }) async {
    failureLog.add({'table': table, 'id': id, 'error': error, 'permanent': permanent});
    final list = table == 'offline_orders' ? orders : collections;
    for (final row in list) {
      if (row['id'] == id) {
        row['syncStatus'] = permanent ? 'FAILED_PERMANENT' : 'RETRYING';
        row['retryCount'] = (row['retryCount'] as int? ?? 0) + 1;
        row['lastError'] = error;
      }
    }
  }

  @override
  Future<void> syncProducts(List<dynamic> productsData) async {
    cachedProducts = List<dynamic>.from(productsData);
  }

  @override
  Future<void> syncRetailers(List<dynamic> retailersData) async {
    cachedRetailers = List<dynamic>.from(retailersData);
  }
}

void main() {
  group('M2: OfflineSyncService Multi-Page Catalog & Safe Failure Handling', () {
    test('paginates through all /products pages using products envelope without wiping cache', () async {
      final store = InMemoryOfflineSyncStore();
      final client = MockClient((request) async {
        if (request.url.path.endsWith('/products')) {
          final page = request.url.queryParameters['page'] ?? '1';
          if (page == '1') {
            return http.Response(
              jsonEncode({
                'success': true,
                'page': 1,
                'pages': 2,
                'products': [
                  {'_id': 'p1', 'name': 'Wire 1.5mm', 'sku': 'W15', 'basePrice': 100},
                  {'_id': 'p2', 'name': 'LED 9W', 'sku': 'L9', 'basePrice': 80},
                ],
              }),
              200,
            );
          }
          return http.Response(
            jsonEncode({
              'success': true,
              'page': 2,
              'pages': 2,
              'products': [
                {'_id': 'p3', 'name': 'Switch 6A', 'sku': 'S6', 'basePrice': 40},
              ],
            }),
            200,
          );
        }
        if (request.url.path.endsWith('/retailers')) {
          return http.Response(
            jsonEncode([
              {'_id': 'r1', 'shopName': 'Noor Electric', 'creditLimit': 50000, 'creditFrozen': true},
            ]),
            200,
          );
        }
        return http.Response('Not found', 404);
      });

      final syncService = OfflineSyncService(
        apiService: ApiService(client: client),
        store: store,
      );

      await syncService.syncAllData();

      expect(store.cachedProducts.length, 3);
      expect(store.cachedRetailers.length, 1);
    });

    test('preserves existing product cache when page 2 fails mid-sync', () async {
      final store = InMemoryOfflineSyncStore()
        ..cachedProducts = [
          {'_id': 'existing-1', 'name': 'Existing SKU'},
        ];

      final client = MockClient((request) async {
        if (request.url.path.endsWith('/products')) {
          final page = request.url.queryParameters['page'] ?? '1';
          if (page == '1') {
            return http.Response(
              jsonEncode({
                'success': true,
                'page': 1,
                'pages': 2,
                'products': [{'_id': 'p1', 'name': 'New SKU'}],
              }),
              200,
            );
          }
          return http.Response('Internal Server Error', 500);
        }
        return http.Response(jsonEncode([]), 200);
      });

      final syncService = OfflineSyncService(
        apiService: ApiService(client: client),
        store: store,
      );

      await syncService.syncAllData();

      expect(store.cachedProducts.length, 1);
      expect(store.cachedProducts.first['_id'], 'existing-1');
    });

    test('sends Idempotency-Key, quarantines permanent 400 and synthetic quick-* IDs, retries 503', () async {
      final sentHeaders = <String, String?>{};
      final store = InMemoryOfflineSyncStore()
        ..collections = [
          {
            'id': 1,
            'clientSyncId': 'sync-col-ok',
            'retailerId': 'r1',
            'amount': 500,
            'mode': 'Cash',
          },
          {
            'id': 2,
            'clientSyncId': 'sync-col-503',
            'retailerId': 'r2',
            'amount': 800,
            'mode': 'UPI',
          },
        ]
        ..orders = [
          {
            'id': 10,
            'clientSyncId': 'sync-ord-quick',
            'retailerId': 'r1',
            'itemsJson': jsonEncode([{'id': 'quick-123', 'quantity': 1}]),
            'totalValue': 100,
          },
          {
            'id': 11,
            'clientSyncId': 'sync-ord-400',
            'retailerId': 'r1',
            'itemsJson': jsonEncode([{'product': 'p1', 'quantity': 2}]),
            'totalValue': 200,
          },
        ];

      final client = MockClient((request) async {
        if (request.url.path.endsWith('/collections')) {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          sentHeaders[body['clientSyncId'] as String] = request.headers['Idempotency-Key'];
          if (body['clientSyncId'] == 'sync-col-ok') {
            return http.Response(jsonEncode({'success': true}), 201);
          }
          return http.Response(jsonEncode({'message': 'DB down'}), 503);
        }
        if (request.url.path.endsWith('/orders')) {
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          sentHeaders[body['clientSyncId'] as String] = request.headers['Idempotency-Key'];
          return http.Response(jsonEncode({'message': 'Insufficient stock'}), 400);
        }
        return http.Response(jsonEncode({'products': [], 'page': 1, 'pages': 1}), 200);
      });

      final syncService = OfflineSyncService(
        apiService: ApiService(client: client),
        store: store,
      );

      await syncService.syncAllData();

      // Idempotency-Key headers match clientSyncId
      expect(sentHeaders['sync-col-ok'], 'sync-col-ok');
      expect(sentHeaders['sync-col-503'], 'sync-col-503');
      expect(sentHeaders['sync-ord-400'], 'sync-ord-400');

      // Successful collection cleared; 503 collection marked RETRYING
      expect(store.collections.length, 1);
      expect(store.collections.first['syncStatus'], 'RETRYING');
      expect(store.collections.first['retryCount'], 1);

      // Synthetic quick-* and HTTP 400 orders marked FAILED_PERMANENT
      expect(store.orders.every((o) => o['syncStatus'] == 'FAILED_PERMANENT'), isTrue);
    });

    test('Retailer model round-trips creditFrozen through JSON and SQLite maps', () {
      final r = Retailer.fromJson({
        '_id': 'r-frozen',
        'shopName': 'Frozen Traders',
        'outstandingBalance': 25000,
        'creditLimit': 20000,
        'creditFrozen': true,
      });
      expect(r.creditFrozen, isTrue);

      final sqliteMap = r.toSqliteMap();
      expect(sqliteMap['creditFrozen'], 1);

      final restored = Retailer.fromSqliteMap(sqliteMap);
      expect(restored.creditFrozen, isTrue);
      expect(restored.shopName, 'Frozen Traders');
    });
  });
}
