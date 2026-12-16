import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/legacy.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:krishidukaan_app/core/models/cart_model.dart';
import 'package:krishidukaan_app/core/models/catalog_model.dart';
import 'package:krishidukaan_app/core/models/listing_model.dart';
import 'package:krishidukaan_app/core/providers/auth_provider.dart';
import 'package:krishidukaan_app/core/providers/cart_provider.dart';
import 'package:krishidukaan_app/core/providers/deliver_to_provider.dart';
import 'package:krishidukaan_app/core/providers/user_provider.dart';
import 'package:krishidukaan_app/core/widgets/product_card.dart';
import 'package:krishidukaan_app/features/marketplace/data/quick_buy.dart';
import 'package:krishidukaan_app/features/marketplace/providers/marketplace_provider.dart';

class _SignedInUser extends Fake implements User {}

class _NoPincode extends DeliverToNotifier {
  @override
  DeliverTo? build() => null;
}

class _RecordingCart extends StateNotifier<List<CartItemModel>>
    implements CartNotifier {
  _RecordingCart() : super([]);

  List<CartItemModel> get items => state;

  @override
  void addItem(CartItemModel item) => state = [...state, item];

  @override
  Future<void> resolveCommercial(CartItemModel item) async {}

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

CatalogModel _product(
  String id, {
  List<VariantModel>? variants,
  bool? isOnline,
}) => CatalogModel(
  id: id,
  name: 'Product $id',
  nameSearch: const ['product'],
  category: 'Fertilizer',
  images: const [],
  price: 450,
  sellerCount: 1,
  variants: variants,
  isOnline: isOnline,
);

void main() {
  testWidgets(
    'Adds multiple cards in place, buys directly, and picks a size when needed',
    (tester) async {
      final cart = _RecordingCart();
      final products = [
        _product('a'),
        _product('b'),
        _product(
          'c',
          variants: const [
            VariantModel(label: '1L', price: 450, stock: null),
            VariantModel(label: '5L', price: 900, stock: null),
          ],
        ),
        _product('d', isOnline: false),
      ];
      final router = GoRouter(
        routes: [
          GoRoute(
            path: '/',
            builder: (_, _) => Scaffold(
              body: Consumer(
                builder: (context, ref, _) {
                  ref.watch(authStateProvider);
                  return Center(
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        for (final product in products)
                          SizedBox(
                            width: 105,
                            height: 261,
                            child: ProductCard(
                              key: ValueKey(product.id),
                              product: product,
                              onTap: () =>
                                  context.push('/product/${product.id}'),
                              onAddToCart: canQuickBuy(product)
                                  ? () => quickAddToCart(context, ref, product)
                                  : null,
                              onBuyNow: canQuickBuy(product)
                                  ? () => quickBuyNow(context, ref, product)
                                  : null,
                              buyNowLabel: needsSizeChoice(product)
                                  ? 'Choose size'
                                  : 'Buy Now',
                            ),
                          ),
                      ],
                    ),
                  );
                },
              ),
            ),
          ),
          GoRoute(
            path: '/checkout',
            builder: (_, _) => const Scaffold(body: Text('Checkout route')),
          ),
          GoRoute(
            path: '/product/:id',
            builder: (_, state) => Scaffold(
              body: Text('Detail route ${state.pathParameters['id']}'),
            ),
          ),
        ],
      );
      addTearDown(router.dispose);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            authStateProvider.overrideWith(
              (_) => Stream.value(_SignedInUser()),
            ),
            currentUserProvider.overrideWith((_) => Stream.value(null)),
            cartProvider.overrideWith((_) => cart),
            deliverToProvider.overrideWith(_NoPincode.new),
            listingsForCatalogProvider.overrideWith(
              (_, id) async => [
                ListingModel(
                  id: 'listing-$id',
                  catalogId: id,
                  sellerPhone: '1234567890',
                  sellerName: 'Test store',
                  sellerType: 'retailer',
                  price: 450,
                  stockQuantity: 5,
                  variants: const [],
                ),
              ],
            ),
          ],
          child: MaterialApp.router(routerConfig: router),
        ),
      );
      await tester.pumpAndSettle();

      Finder action(String id, Finder control) =>
          find.descendant(of: find.byKey(ValueKey(id)), matching: control);

      final cartButton = find.byTooltip('Add to Cart');
      final buyButton = find.byType(FilledButton);
      expect(action('d', cartButton), findsNothing);
      expect(action('d', buyButton), findsNothing);
      await tester.tap(action('a', cartButton));
      await tester.pumpAndSettle();
      await tester.tap(action('b', cartButton));
      await tester.pumpAndSettle();
      expect(cart.items.map((item) => item.catalogId), ['a', 'b']);
      expect(find.byType(ProductCard), findsNWidgets(4));

      await tester.tap(action('a', buyButton));
      await tester.pumpAndSettle();
      expect(find.text('Checkout route'), findsOneWidget);
      expect(cart.items.map((item) => item.catalogId), ['a', 'b', 'a']);

      router.pop();
      await tester.pumpAndSettle();
      await tester.tap(action('c', buyButton));
      await tester.pumpAndSettle();
      expect(find.text('Detail route c'), findsOneWidget);
      expect(cart.items, hasLength(3));
    },
  );
}
