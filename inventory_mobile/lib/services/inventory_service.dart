import 'dart:convert';
import 'api_service.dart';
import 'offline_sync_service.dart';

class InventoryService {
  final ApiService _apiService;

  InventoryService({ApiService? apiService}) : _apiService = apiService ?? ApiService();

  Future<List<dynamic>> fetchInventory() async {
    try {
      final response = await _apiService.getRequest('/products');
      if (response.statusCode == 200) {
        final decoded = jsonDecode(response.body);
        final list = OfflineSyncService.parseProductsEnvelope(decoded);
        return list ?? [];
      } else {
        throw Exception('Failed to load inventory: ${response.statusCode}');
      }
    } catch (e) {
      throw Exception('Network error: $e');
    }
  }

  Future<Map<String, dynamic>> fetchProductByBarcode(String barcode) async {
    try {
      final encoded = Uri.encodeComponent(barcode.trim());
      final response = await _apiService.getRequest('/products/barcode/$encoded');
      if (response.statusCode == 200) {
        final decoded = jsonDecode(response.body);
        if (decoded is Map<String, dynamic>) {
          return decoded;
        }
        return {'error': 'Invalid product payload'};
      } else if (response.statusCode == 404) {
        return {'error': 'Product not found'};
      } else {
        throw Exception('Failed to load product');
      }
    } catch (e) {
      throw Exception('Network error: $e');
    }
  }
}
