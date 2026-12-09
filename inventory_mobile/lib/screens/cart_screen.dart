import 'package:flutter/material.dart';
import 'dart:convert';
import '../services/db_helper.dart';

class CartScreen extends StatefulWidget {
  final Map<String, dynamic> retailer; // Offline retailer data (id, creditLimit, outstandingBalance, creditFrozen)

  const CartScreen({super.key, required this.retailer});

  @override
  State<CartScreen> createState() => _CartScreenState();
}

class _CartScreenState extends State<CartScreen> {
  List<Map<String, dynamic>> _catalog = [];
  final List<Map<String, dynamic>> _cart = [];
  String _searchQuery = '';
  bool _isProcessing = false;

  @override
  void initState() {
    super.initState();
    _loadCatalog();
  }

  void _loadCatalog() async {
    try {
      final db = await DatabaseHelper.instance.database;
      final products = await db.query('products');
      if (!mounted) return;
      setState(() {
        _catalog = products;
      });
    } catch (_) {
      // Leave empty catalog if local SQLite is unavailable
    }
  }

  void _addToCart(Map<String, dynamic> product) {
    final productId = product['id']?.toString() ?? '';
    if (productId.isEmpty || productId.startsWith('quick-')) return;

    final index = _cart.indexWhere((item) => item['id'] == productId);
    if (index >= 0) {
      setState(() {
        _cart[index]['quantity']++;
      });
    } else {
      setState(() {
        _cart.add({
          'id': productId,
          'product': productId,
          'name': product['name'],
          'price': product['price'],
          'quantity': 1,
        });
      });
    }
  }

  double get _cartTotal {
    return _cart.fold(0.0, (sum, item) => sum + ((item['price'] as num) * (item['quantity'] as num)));
  }

  bool get _isCreditFrozen {
    final raw = widget.retailer['creditFrozen'];
    return raw == true || raw == 1;
  }

  bool get _isOverCreditLimit {
    final outstanding = (widget.retailer['outstandingBalance'] as num?)?.toDouble() ?? 0.0;
    final limit = (widget.retailer['creditLimit'] as num?)?.toDouble() ?? 10000.0;
    return (outstanding + _cartTotal) > limit;
  }

  void _placeOfflineOrder() async {
    if (_cart.isEmpty) return;

    if (_isCreditFrozen) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Credit is frozen for this retailer. Contact Manager to unfreeze before placing Credit orders.'),
          backgroundColor: Colors.red,
        ),
      );
      return;
    }

    setState(() => _isProcessing = true);

    try {
      final orderData = {
        'clientSyncId': DatabaseHelper.generateUuid(),
        'retailerId': widget.retailer['id'] ?? widget.retailer['_id'],
        'itemsJson': jsonEncode(_cart),
        'totalValue': _cartTotal,
        'status': 'Pending',
        'syncStatus': 'PENDING',
        'retryCount': 0,
        'timestamp': DateTime.now().toIso8601String(),
      };

      await DatabaseHelper.instance.addOfflineOrder(orderData);

      if (!mounted) return;
      final msg = _isOverCreditLimit
          ? 'Order queued offline (will hold for Manager Credit Approval on sync).'
          : 'Order saved offline successfully!';
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
      Navigator.pop(context);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Failed: $e')));
    } finally {
      if (mounted) setState(() => _isProcessing = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final filtered = _catalog
        .where((p) => p['name'].toString().toLowerCase().contains(_searchQuery.toLowerCase()))
        .toList();

    return Scaffold(
      appBar: AppBar(
        title: Text("Fast Cart - ${widget.retailer['shopName'] ?? 'Shop'}"),
      ),
      body: Column(
        children: [
          if (_isCreditFrozen)
            Container(
              width: double.infinity,
              color: Colors.red.shade100,
              padding: const EdgeInsets.all(10),
              child: const Text(
                'Credit Frozen: Credit orders are blocked until Manager unfreezes this account.',
                style: TextStyle(color: Colors.red, fontWeight: FontWeight.bold),
              ),
            ),
          // 1. Search Bar
          Padding(
            padding: const EdgeInsets.all(8.0),
            child: TextField(
              decoration: const InputDecoration(
                prefixIcon: Icon(Icons.search),
                hintText: 'Search catalog items...',
                border: OutlineInputBorder(),
              ),
              onChanged: (val) => setState(() => _searchQuery = val),
            ),
          ),
          // 2. Catalog Grid/List
          Expanded(
            flex: 3,
            child: ListView.builder(
              itemCount: filtered.length,
              itemBuilder: (context, i) {
                final p = filtered[i];
                return ListTile(
                  title: Text(p['name']?.toString() ?? ''),
                  subtitle: Text("Price: ₹${p['price']} | Stock: ${p['stockCount']}"),
                  trailing: IconButton(
                    icon: const Icon(Icons.add_shopping_cart, color: Colors.blue),
                    onPressed: () => _addToCart(p),
                  ),
                );
              },
            ),
          ),
          const Divider(thickness: 2),
          // 3. Current Cart
          Expanded(
            flex: 2,
            child: Column(
              children: [
                const Padding(
                  padding: EdgeInsets.all(8.0),
                  child: Text('Current Cart', style: TextStyle(fontWeight: FontWeight.bold)),
                ),
                Expanded(
                  child: ListView.builder(
                    itemCount: _cart.length,
                    itemBuilder: (context, i) {
                      final c = _cart[i];
                      return ListTile(
                        title: Text(c['name']?.toString() ?? ''),
                        trailing: Text(
                          "${c['quantity']} x ₹${c['price']} = ₹${((c['price'] as num) * (c['quantity'] as num)).toStringAsFixed(2)}",
                        ),
                      );
                    },
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.all(16.0),
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Total: ₹${_cartTotal.toStringAsFixed(2)}',
                            style: const TextStyle(fontSize: 18, fontWeight: FontWeight.bold),
                          ),
                          if (_isOverCreditLimit)
                            const Text(
                              'Over Credit Limit (Pending Approval)',
                              style: TextStyle(color: Colors.orange, fontWeight: FontWeight.bold, fontSize: 12),
                            ),
                        ],
                      ),
                      ElevatedButton(
                        onPressed: (_isProcessing || _isCreditFrozen) ? null : _placeOfflineOrder,
                        style: ElevatedButton.styleFrom(
                          backgroundColor: _isOverCreditLimit ? Colors.orange : Colors.green,
                        ),
                        child: _isProcessing
                            ? const CircularProgressIndicator()
                            : const Text('PLACE ORDER'),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
