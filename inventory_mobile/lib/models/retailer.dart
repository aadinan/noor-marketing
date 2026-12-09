import 'dart:convert';

class Retailer {
  final String id;
  final String? shopName;
  final String? ownerName;
  final double? outstandingBalance;
  final double? creditLimit;
  final bool creditFrozen;
  final String? gstNumber;
  final Map<String, dynamic>? address;
  final int? trustScore;

  Retailer({
    required this.id,
    this.shopName,
    this.ownerName,
    this.outstandingBalance,
    this.creditLimit,
    this.creditFrozen = false,
    this.gstNumber,
    this.address,
    this.trustScore,
  });

  factory Retailer.fromJson(Map<String, dynamic> json) {
    return Retailer(
      id: (json['_id'] ?? json['id'] ?? '').toString(),
      shopName: json['shopName']?.toString(),
      ownerName: json['ownerName']?.toString(),
      outstandingBalance: (json['outstandingBalance'] as num?)?.toDouble(),
      creditLimit: (json['creditLimit'] as num?)?.toDouble(),
      creditFrozen: json['creditFrozen'] == true || json['creditFrozen'] == 1,
      gstNumber: json['gstNumber']?.toString(),
      address: json['address'] is Map ? Map<String, dynamic>.from(json['address']) : null,
      trustScore: (json['metrics'] is Map && json['metrics']['trustScore'] != null)
          ? (json['metrics']['trustScore'] as num).toInt()
          : null,
    );
  }

  Map<String, dynamic> toJson() {
    return {
      '_id': id,
      'shopName': shopName,
      'ownerName': ownerName,
      'outstandingBalance': outstandingBalance,
      'creditLimit': creditLimit,
      'creditFrozen': creditFrozen,
      'gstNumber': gstNumber,
      'address': address,
      'metrics': trustScore != null ? {'trustScore': trustScore} : null,
    };
  }

  Map<String, dynamic> toSqliteMap() {
    return {
      'id': id,
      'shopName': shopName,
      'ownerName': ownerName,
      'outstandingBalance': outstandingBalance,
      'creditLimit': creditLimit,
      'creditFrozen': creditFrozen ? 1 : 0,
      'gstNumber': gstNumber,
      'address': address != null ? jsonEncode(address) : null,
      'trustScore': trustScore,
    };
  }

  factory Retailer.fromSqliteMap(Map<String, dynamic> map) {
    return Retailer(
      id: (map['id'] ?? '').toString(),
      shopName: map['shopName']?.toString(),
      ownerName: map['ownerName']?.toString(),
      outstandingBalance: (map['outstandingBalance'] as num?)?.toDouble(),
      creditLimit: (map['creditLimit'] as num?)?.toDouble(),
      creditFrozen: map['creditFrozen'] == 1 || map['creditFrozen'] == true,
      gstNumber: map['gstNumber']?.toString(),
      address: map['address'] != null ? jsonDecode(map['address']) as Map<String, dynamic> : null,
      trustScore: (map['trustScore'] as num?)?.toInt(),
    );
  }
}
