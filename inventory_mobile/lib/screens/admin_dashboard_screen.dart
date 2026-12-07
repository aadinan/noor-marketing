import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../services/api_service.dart';
import '../services/auth_service.dart';
import 'inventory_list_screen.dart';
import 'manager_dashboard_screen.dart';

class AdminDashboardScreen extends StatefulWidget {
  const AdminDashboardScreen({super.key});

  @override
  State<AdminDashboardScreen> createState() => _AdminDashboardScreenState();
}

class _AdminDashboardScreenState extends State<AdminDashboardScreen> {
  final ApiService _api = ApiService();

  bool _loading = true;
  String? _error;
  Map<String, dynamic> _today = {};
  int _totalRetailers = 0;
  List<dynamic> _users = [];
  List<dynamic> _auditLogs = [];

  @override
  void initState() {
    super.initState();
    _loadAdminHQ();
  }

  Future<void> _loadAdminHQ() async {
    setState(() {
      _loading = true;
      _error = null;
    });

    try {
      final results = await Future.wait([
        _api.getRequest('/dashboard/admin'),
        _api.getRequest('/users'),
        _api.getRequest('/users/audit-logs'),
      ]);

      final dashRes = results[0];
      final usersRes = results[1];
      final logsRes = results[2];

      if (!mounted) return;

      if (dashRes.statusCode != 200) {
        setState(() {
          _error = 'Failed to load Admin HQ (${dashRes.statusCode})';
          _loading = false;
        });
        return;
      }

      final dashData = jsonDecode(dashRes.body) as Map<String, dynamic>;
      final usersData = usersRes.statusCode == 200 ? jsonDecode(usersRes.body) : [];
      final logsData = logsRes.statusCode == 200 ? jsonDecode(logsRes.body) : [];

      setState(() {
        _today = (dashData['today'] as Map<String, dynamic>?) ?? {};
        _totalRetailers = (dashData['totalRetailers'] as num?)?.toInt() ?? 0;
        _users = usersData is List
            ? usersData
            : ((usersData is Map && usersData['data'] is List) ? usersData['data'] as List : []);
        _auditLogs = logsData is List
            ? logsData
            : ((logsData is Map && logsData['data'] is List) ? logsData['data'] as List : []);
        _loading = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = 'Network error: $e';
        _loading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final auth = context.watch<AuthService>();
    final revenue = _today['revenue'] ?? 0;
    final collected = _today['collected'] ?? 0;
    final orders = _today['orders'] ?? 0;
    final outstanding = _today['outstandingDebts'] ?? 0;

    return Scaffold(
      appBar: AppBar(
        title: const Text('Admin HQ'),
        actions: [
          IconButton(
            icon: const Icon(Icons.refresh),
            tooltip: 'Refresh',
            onPressed: _loadAdminHQ,
          ),
          IconButton(
            icon: const Icon(Icons.logout),
            tooltip: 'Logout',
            onPressed: () => context.read<AuthService>().logout(),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: _loadAdminHQ,
        child: _loading
            ? const Center(child: CircularProgressIndicator())
            : _error != null
                ? ListView(
                    padding: const EdgeInsets.all(24),
                    children: [
                      const SizedBox(height: 60),
                      Icon(Icons.error_outline, size: 48, color: Colors.red.shade400),
                      const SizedBox(height: 12),
                      Text(_error!, textAlign: TextAlign.center),
                      const SizedBox(height: 16),
                      ElevatedButton(
                        onPressed: _loadAdminHQ,
                        child: const Text('Retry'),
                      ),
                    ],
                  )
                : ListView(
                    padding: const EdgeInsets.all(16),
                    children: [
                      Text(
                        'Admin HQ · ${auth.name ?? 'Admin'}',
                        style: const TextStyle(fontSize: 20, fontWeight: FontWeight.bold),
                      ),
                      const SizedBox(height: 12),
                      GridView.count(
                        crossAxisCount: 2,
                        shrinkWrap: true,
                        physics: const NeverScrollableScrollPhysics(),
                        mainAxisSpacing: 10,
                        crossAxisSpacing: 10,
                        childAspectRatio: 1.6,
                        children: [
                          _KpiCard(title: "Today's Revenue", value: '₹$revenue', color: Colors.blue),
                          _KpiCard(title: 'Collected Today', value: '₹$collected', color: Colors.green),
                          _KpiCard(title: 'Orders / Shops', value: '$orders / $_totalRetailers', color: Colors.indigo),
                          _KpiCard(title: 'Market Debt', value: '₹$outstanding', color: Colors.red),
                        ],
                      ),
                      const SizedBox(height: 16),
                      Row(
                        children: [
                          Expanded(
                            child: ElevatedButton.icon(
                              icon: const Icon(Icons.inventory_2),
                              label: const Text('Inventory'),
                              onPressed: () {
                                Navigator.push(
                                  context,
                                  MaterialPageRoute(builder: (_) => const InventoryListScreen()),
                                );
                              },
                            ),
                          ),
                          const SizedBox(width: 10),
                          Expanded(
                            child: OutlinedButton.icon(
                              icon: const Icon(Icons.verified_user),
                              label: const Text('Approvals'),
                              onPressed: () {
                                Navigator.push(
                                  context,
                                  MaterialPageRoute(builder: (_) => const ManagerDashboardScreen()),
                                );
                              },
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 20),
                      Text(
                        'Staff Accounts (${_users.length})',
                        style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
                      ),
                      const SizedBox(height: 8),
                      if (_users.isEmpty)
                        const Card(
                          child: Padding(
                            padding: EdgeInsets.all(16),
                            child: Text('No staff accounts loaded.'),
                          ),
                        )
                      else
                        ..._users.take(10).map((u) {
                          final username = (u['username'] ?? 'User').toString();
                          final role = (u['role'] ?? 'Staff').toString();
                          return Card(
                            margin: const EdgeInsets.only(bottom: 6),
                            child: ListTile(
                              dense: true,
                              leading: const CircleAvatar(child: Icon(Icons.person, size: 18)),
                              title: Text(username, style: const TextStyle(fontWeight: FontWeight.w600)),
                              trailing: Chip(
                                label: Text(role, style: const TextStyle(fontSize: 11)),
                              ),
                            ),
                          );
                        }),
                      const SizedBox(height: 20),
                      Text(
                        'Recent Audit Logs (${_auditLogs.length})',
                        style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold),
                      ),
                      const SizedBox(height: 8),
                      if (_auditLogs.isEmpty)
                        const Card(
                          child: Padding(
                            padding: EdgeInsets.all(16),
                            child: Text('No recent audit events.'),
                          ),
                        )
                      else
                        ..._auditLogs.take(10).map((log) {
                          final action = (log['action'] ?? 'ACTION').toString();
                          final model = (log['targetModel'] ?? '').toString();
                          final actor = log['performedBy'] is Map
                              ? (log['performedBy']['username'] ?? 'System').toString()
                              : (log['performedBy'] ?? 'System').toString();
                          return Card(
                            margin: const EdgeInsets.only(bottom: 6),
                            child: ListTile(
                              dense: true,
                              leading: const Icon(Icons.security, size: 20, color: Colors.blueGrey),
                              title: Text(action, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13)),
                              subtitle: Text('$actor${model.isNotEmpty ? ' · $model' : ''}'),
                            ),
                          );
                        }),
                    ],
                  ),
      ),
    );
  }
}

class _KpiCard extends StatelessWidget {
  final String title;
  final String value;
  final Color color;

  const _KpiCard({
    required this.title,
    required this.value,
    required this.color,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: color.withValues(alpha: 0.25)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Text(
            title,
            style: TextStyle(fontSize: 11, color: Colors.grey.shade700, fontWeight: FontWeight.w600),
          ),
          const SizedBox(height: 4),
          Text(
            value,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold, color: color),
          ),
        ],
      ),
    );
  }
}
