import 'dart:io';
import 'dart:math';
import 'package:sqflite/sqflite.dart';
import 'package:path/path.dart';
import 'package:path_provider/path_provider.dart';
import '../models/retailer.dart';

class DatabaseHelper {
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
      version: 2,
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

    // 2. RETAILERS TABLE (Credit Limit Enforcement)
    await db.execute('''
      CREATE TABLE retailers (
        id TEXT PRIMARY KEY,
        shopName TEXT,
        ownerName TEXT,
        outstandingBalance REAL,
        creditLimit REAL,
        gstNumber TEXT,
        address TEXT,
        trustScore INTEGER
      )
    ''');

    // 3. OFFLINE QUEUE: ORDERS (with deterministic clientSyncId idempotency key)
    await db.execute('''
      CREATE TABLE offline_orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        clientSyncId TEXT UNIQUE,
        retailerId TEXT,
        itemsJson TEXT,
        totalValue REAL,
        status TEXT,
        timestamp TEXT
      )
    ''');

    // 4. OFFLINE QUEUE: COLLECTIONS (with deterministic clientSyncId idempotency key)
    await db.execute('''
      CREATE TABLE offline_collections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        clientSyncId TEXT UNIQUE,
        retailerId TEXT,
        amount REAL,
        mode TEXT,
        reference TEXT,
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

      // Backfill deterministic UUIDs for any pre-upgrade queued records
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
  }

  // --- Helpers ---

  Future<void> addOfflineOrder(Map<String, dynamic> order) async {
    final db = await instance.database;
    final record = Map<String, dynamic>.from(order);
    record['clientSyncId'] = (record['clientSyncId'] as String?)?.isNotEmpty == true
        ? record['clientSyncId']
        : generateUuid();
    await db.insert('offline_orders', record, conflictAlgorithm: ConflictAlgorithm.ignore);
  }

  Future<List<Map<String, dynamic>>> getOfflineOrders() async {
    final db = await instance.database;
    return await db.query('offline_orders');
  }

  Future<void> addOfflineCollection(Map<String, dynamic> collection) async {
    final db = await instance.database;
    final record = Map<String, dynamic>.from(collection);
    record['clientSyncId'] = (record['clientSyncId'] as String?)?.isNotEmpty == true
        ? record['clientSyncId']
        : generateUuid();
    await db.insert('offline_collections', record, conflictAlgorithm: ConflictAlgorithm.ignore);
  }

  Future<List<Map<String, dynamic>>> getOfflineCollections() async {
    final db = await instance.database;
    return await db.query('offline_collections');
  }

  // Clear specific queues upon successful sync
  Future<void> clearOfflineQueue(String table, int id) async {
    final db = await instance.database;
    await db.delete(table, where: 'id = ?', whereArgs: [id]);
  }

  // Utility to sync catalog from backend
  Future<void> syncProducts(List<dynamic> productsData) async {
    final db = await instance.database;
    Batch batch = db.batch();
    await db.delete('products'); // Clear old
    for (var p in productsData) {
      batch.insert('products', {
        'id': p['_id'],
        'name': p['name'],
        'brand': p['brand'],
        'sku': p['sku'],
        'price': (p['basePrice'] != null) ? (p['basePrice'] as num).toDouble() : 0.0,
        'stockCount': (p['inventory'] != null && p['inventory']['stockCount'] != null) ? p['inventory']['stockCount'] : 0,
      });
    }
    await batch.commit();
  }

  // Utility to sync retailers for credit enforcement
  Future<void> syncRetailers(List<dynamic> retailersData) async {
    final db = await instance.database;
    Batch batch = db.batch();
    await db.delete('retailers');
    for (var r in retailersData) {
      final retailer = Retailer.fromJson(r as Map<String, dynamic>);
      batch.insert('retailers', retailer.toSqliteMap());
    }
    await batch.commit();
  }
}
