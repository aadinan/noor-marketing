import 'dart:io';
import 'dart:math';
import 'package:sqflite/sqflite.dart';
import 'package:path/path.dart';
import 'package:path_provider/path_provider.dart';
import '../models/retailer.dart';

/// Storage contract used by OfflineSyncService (implemented by DatabaseHelper
/// and mockable in unit tests without native SQLite binaries).
abstract class OfflineSyncStore {
  Future<List<Map<String, dynamic>>> getOfflineOrders();
  Future<List<Map<String, dynamic>>> getOfflineCollections();
  Future<void> clearOfflineQueue(String table, int id);
  Future<void> markOfflineSyncFailure(
    String table,
    int id, {
    required String error,
    required bool permanent,
  });
  Future<void> syncProducts(List<dynamic> productsData);
  Future<void> syncRetailers(List<dynamic> retailersData);
}

class DatabaseHelper implements OfflineSyncStore {
  static final DatabaseHelper instance = DatabaseHelper._init();
  static Database? _database;
  static final Random _secureRandom = Random.secure();

  DatabaseHelper._init();

  /// Generates an RFC 4122 v4 UUID without extra external package dependencies.
  static String generateUuid() {
    final bytes = List<int>.generate(16, (_) => _secureRandom.nextInt(256));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    String hex(int b) => b.toRadixString(16).padLeft(2, '0');
    final h = bytes.map(hex).join();
    return '${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-${h.substring(16, 20)}-${h.substring(20, 32)}';
  }

  Future<Database> get database async {
    if (_database != null) return _database!;
    _database = await _initDB('inventory_offline.db');
    return _database!;
  }

  Future<Database> _initDB(String filePath) async {
    Directory documentsDirectory = await getApplicationDocumentsDirectory();
    String path = join(documentsDirectory.path, filePath);

    return await openDatabase(
      path,
      version: 3,
      onCreate: _createDB,
      onUpgrade: _upgradeDB,
    );
  }

  Future<void> _createDB(Database db, int version) async {
    // 1. PRODUCTS TABLE
    await db.execute('''
      CREATE TABLE products (
        id TEXT PRIMARY KEY,
        name TEXT,
        brand TEXT,
        sku TEXT,
        price REAL,
        stockCount INTEGER
      )
    ''');

    // 2. RETAILERS TABLE (Credit Limit & Freeze Enforcement)
    await db.execute('''
      CREATE TABLE retailers (
        id TEXT PRIMARY KEY,
        shopName TEXT,
        ownerName TEXT,
        outstandingBalance REAL,
        creditLimit REAL,
        creditFrozen INTEGER DEFAULT 0,
        gstNumber TEXT,
        address TEXT,
        trustScore INTEGER
      )
    ''');

    // 3. OFFLINE QUEUE: ORDERS (v3: deterministic clientSyncId + retry/error tracking)
    await db.execute('''
      CREATE TABLE offline_orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        clientSyncId TEXT UNIQUE,
        retailerId TEXT,
        itemsJson TEXT,
        totalValue REAL,
        status TEXT,
        syncStatus TEXT DEFAULT 'PENDING',
        retryCount INTEGER DEFAULT 0,
        lastError TEXT,
        timestamp TEXT
      )
    ''');

    // 4. OFFLINE QUEUE: COLLECTIONS (v3: deterministic clientSyncId + retry/error tracking)
    await db.execute('''
      CREATE TABLE offline_collections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        clientSyncId TEXT UNIQUE,
        retailerId TEXT,
        amount REAL,
        mode TEXT,
        reference TEXT,
        syncStatus TEXT DEFAULT 'PENDING',
        retryCount INTEGER DEFAULT 0,
        lastError TEXT,
        timestamp TEXT
      )
    ''');
  }

  Future<void> _upgradeDB(Database db, int oldVersion, int newVersion) async {
    if (oldVersion < 2) {
      await db.execute('ALTER TABLE offline_orders ADD COLUMN clientSyncId TEXT');
      await db.execute('ALTER TABLE offline_collections ADD COLUMN clientSyncId TEXT');
      await db.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_offline_orders_sync_id ON offline_orders(clientSyncId)');
      await db.execute('CREATE UNIQUE INDEX IF NOT EXISTS idx_offline_collections_sync_id ON offline_collections(clientSyncId)');

      final existingOrders = await db.query('offline_orders', where: 'clientSyncId IS NULL');
      for (final row in existingOrders) {
        await db.update(
          'offline_orders',
          {'clientSyncId': generateUuid()},
          where: 'id = ?',
          whereArgs: [row['id']],
        );
      }

      final existingCollections = await db.query('offline_collections', where: 'clientSyncId IS NULL');
      for (final row in existingCollections) {
        await db.update(
          'offline_collections',
          {'clientSyncId': generateUuid()},
          where: 'id = ?',
          whereArgs: [row['id']],
        );
      }
    }

    if (oldVersion < 3) {
      await db.execute('ALTER TABLE retailers ADD COLUMN creditFrozen INTEGER DEFAULT 0');
      await db.execute("ALTER TABLE offline_orders ADD COLUMN syncStatus TEXT DEFAULT 'PENDING'");
      await db.execute('ALTER TABLE offline_orders ADD COLUMN retryCount INTEGER DEFAULT 0');
      await db.execute('ALTER TABLE offline_orders ADD COLUMN lastError TEXT');
      await db.execute("ALTER TABLE offline_collections ADD COLUMN syncStatus TEXT DEFAULT 'PENDING'");
      await db.execute('ALTER TABLE offline_collections ADD COLUMN retryCount INTEGER DEFAULT 0');
      await db.execute('ALTER TABLE offline_collections ADD COLUMN lastError TEXT');
    }
  }

  // --- Helpers ---

  Future<void> addOfflineOrder(Map<String, dynamic> order) async {
    final db = await instance.database;
    final record = Map<String, dynamic>.from(order);
    record['clientSyncId'] = (record['clientSyncId'] as String?)?.isNotEmpty == true
        ? record['clientSyncId']
        : generateUuid();
    record['syncStatus'] ??= 'PENDING';
    record['retryCount'] ??= 0;
    await db.insert('offline_orders', record, conflictAlgorithm: ConflictAlgorithm.ignore);
  }

  @override
  Future<List<Map<String, dynamic>>> getOfflineOrders() async {
    final db = await instance.database;
    return await db.query(
      'offline_orders',
      where: "syncStatus IS NULL OR syncStatus != 'FAILED_PERMANENT'",
    );
  }

  Future<void> addOfflineCollection(Map<String, dynamic> collection) async {
    final db = await instance.database;
    final record = Map<String, dynamic>.from(collection);
    record['clientSyncId'] = (record['clientSyncId'] as String?)?.isNotEmpty == true
        ? record['clientSyncId']
        : generateUuid();
    record['syncStatus'] ??= 'PENDING';
    record['retryCount'] ??= 0;
    await db.insert('offline_collections', record, conflictAlgorithm: ConflictAlgorithm.ignore);
  }

  @override
  Future<List<Map<String, dynamic>>> getOfflineCollections() async {
    final db = await instance.database;
    return await db.query(
      'offline_collections',
      where: "syncStatus IS NULL OR syncStatus != 'FAILED_PERMANENT'",
    );
  }

  @override
  Future<void> clearOfflineQueue(String table, int id) async {
    final db = await instance.database;
    await db.delete(table, where: 'id = ?', whereArgs: [id]);
  }

  @override
  Future<void> markOfflineSyncFailure(
    String table,
    int id, {
    required String error,
    required bool permanent,
  }) async {
    final db = await instance.database;
    final status = permanent ? 'FAILED_PERMANENT' : 'RETRYING';
    await db.rawUpdate(
      'UPDATE $table SET syncStatus = ?, retryCount = COALESCE(retryCount, 0) + 1, lastError = ? WHERE id = ?',
      [status, error.length > 500 ? error.substring(0, 500) : error, id],
    );
  }

  /// Transactional product catalog sync (F-04): rolls back on any error so local cache is never wiped.
  @override
  Future<void> syncProducts(List<dynamic> productsData) async {
    final db = await instance.database;
    await db.transaction((txn) async {
      await txn.delete('products');
      final batch = txn.batch();
      for (final raw in productsData) {
        if (raw is! Map) continue;
        final id = (raw['_id'] ?? raw['id'])?.toString();
        if (id == null || id.isEmpty) continue;
        batch.insert(
          'products',
          {
            'id': id,
            'name': raw['name']?.toString() ?? '',
            'brand': raw['brand']?.toString() ?? '',
            'sku': raw['sku']?.toString() ?? '',
            'price': (raw['basePrice'] is num) ? (raw['basePrice'] as num).toDouble() : 0.0,
            'stockCount': (raw['inventory'] is Map && raw['inventory']['stockCount'] is num)
                ? (raw['inventory']['stockCount'] as num).toInt()
                : 0,
          },
          conflictAlgorithm: ConflictAlgorithm.replace,
        );
      }
      await batch.commit(noResult: true);
    });
  }

  /// Transactional retailer cache sync (F-04): rolls back on any error so local cache is never wiped.
  @override
  Future<void> syncRetailers(List<dynamic> retailersData) async {
    final db = await instance.database;
    await db.transaction((txn) async {
      await txn.delete('retailers');
      final batch = txn.batch();
      for (final raw in retailersData) {
        if (raw is! Map) continue;
        final retailer = Retailer.fromJson(Map<String, dynamic>.from(raw));
        if (retailer.id.isEmpty) continue;
        batch.insert(
          'retailers',
          retailer.toSqliteMap(),
          conflictAlgorithm: ConflictAlgorithm.replace,
        );
      }
      await batch.commit(noResult: true);
    });
  }
}
