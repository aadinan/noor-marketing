import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:provider/provider.dart';

import 'package:inventory_mobile/main.dart';
import 'package:inventory_mobile/screens/cart_screen.dart';
import 'package:inventory_mobile/screens/login_screen.dart';
import 'package:inventory_mobile/services/auth_service.dart';

void main() {
  testWidgets('InventoryApp starts on LoginScreen with Username, Password, and visibility toggle',
      (WidgetTester tester) async {
    await tester.pumpWidget(
      MultiProvider(
        providers: [
          ChangeNotifierProvider(create: (_) => AuthService()),
        ],
        child: const InventoryApp(),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byType(LoginScreen), findsOneWidget);
    expect(find.text('SYSTEM LOGIN'), findsOneWidget);
    expect(find.widgetWithText(TextField, 'Username'), findsOneWidget);
    expect(find.widgetWithText(TextField, 'Password'), findsOneWidget);
    expect(find.byType(ElevatedButton), findsOneWidget);

    // Toggle password visibility icon
    expect(find.byIcon(Icons.visibility_off), findsOneWidget);
    await tester.tap(find.byIcon(Icons.visibility_off));
    await tester.pump();
    expect(find.byIcon(Icons.visibility), findsOneWidget);
  });

  testWidgets('CartScreen displays creditFrozen warning banner and omits synthetic quick-add',
      (WidgetTester tester) async {
    final frozenShop = <String, dynamic>{
      'id': '507f1f77bcf86cd799439011',
      'shopName': 'Frozen Electricals',
      'ownerName': 'Test Owner',
      'phoneNumber': '9999999999',
      'creditLimit': 50000.0,
      'outstandingBalance': 10000.0,
      'creditFrozen': 1,
    };

    await tester.pumpWidget(
      MaterialApp(
        home: CartScreen(retailer: frozenShop),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.textContaining('Frozen Electricals'), findsOneWidget);
    expect(find.textContaining('Credit Frozen'), findsOneWidget);
    // Verify synthetic quick-add button is removed
    expect(find.textContaining('Quick Add'), findsNothing);
  });
}
