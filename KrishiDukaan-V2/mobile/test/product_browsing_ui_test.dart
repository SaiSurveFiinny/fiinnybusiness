import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:krishidukaan_app/core/constants/app_colors.dart';
import 'package:krishidukaan_app/core/models/catalog_model.dart';
import 'package:krishidukaan_app/core/providers/deliver_to_provider.dart';
import 'package:krishidukaan_app/core/widgets/product_card.dart';
import 'package:krishidukaan_app/features/marketplace/widgets/product_order_actions.dart';
import 'package:krishidukaan_app/features/reels/widgets/reel_product_link.dart';

const product = CatalogModel(
  id: 'p1',
  name: 'Power Plus Booster Foliar Fertilizer',
  nameSearch: ['power', 'plus', 'booster'],
  category: 'Fertilizers',
  images: [],
  price: 1500,
  maxDiscountPct: 20,
  sellerCount: 1,
);

class _NoPincode extends DeliverToNotifier {
  @override
  DeliverTo? build() => null;
}

Future<void> _pump(
  WidgetTester tester,
  Widget child, {
  required double width,
  double? height,
  double textScale = 1,
}) {
  return tester.pumpWidget(
    ProviderScope(
      overrides: [deliverToProvider.overrideWith(_NoPincode.new)],
      child: MaterialApp(
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(
            context,
          ).copyWith(textScaler: TextScaler.linear(textScale)),
          child: child!,
        ),
        home: Scaffold(
          body: Center(
            child: SizedBox(width: width, height: height, child: child),
          ),
        ),
      ),
    ),
  );
}

void main() {
  for (final (width, height, textScale) in [
    (92.0, 192.0, 1.0),
    (160.0, 230.0, 1.0),
    (92.0, 276.0, 2.0),
  ]) {
    testWidgets(
      'Product card stays browsable at ${width}dp, ${textScale}x text',
      (tester) async {
        var opened = 0;
        await _pump(
          tester,
          ProductCard(product: product, onTap: () => opened++),
          width: width,
          height: height,
          textScale: textScale,
        );
        expect(find.text(product.name), findsOneWidget);
        expect(find.text('20% OFF'), findsOneWidget);
        expect(find.text('Buy Now'), findsNothing);
        expect(find.byTooltip('Add to Cart'), findsNothing);
        final card = tester.getRect(find.byType(ProductCard));
        await tester.tapAt(card.topRight + const Offset(-12, 35));
        expect(opened, 1);
        expect(tester.takeException(), isNull);
      },
    );
  }

  for (final (width, height, textScale) in [
    (92.0, 248.0, 1.0),
    (160.0, 286.0, 1.0),
    (92.0, 332.0, 2.0),
  ]) {
    testWidgets('Quick actions fit in one row at ${width}dp, ${textScale}x', (
      tester,
    ) async {
      var opened = 0;
      final actions = <String>[];
      await _pump(
        tester,
        ProductCard(
          product: product,
          onTap: () => opened++,
          onAddToCart: () async => actions.add('cart'),
          onBuyNow: () async => actions.add('buy'),
          buyNowLabel: textScale == 2 ? 'Choose size' : 'Buy Now',
        ),
        width: width,
        height: height,
        textScale: textScale,
      );
      final cart = find.byType(OutlinedButton);
      final buy = find.widgetWithText(
        FilledButton,
        textScale == 2 ? 'Choose\nsize' : 'Buy Now',
      );
      expect(find.byTooltip('Add to Cart'), findsOneWidget);
      expect(
        tester.widget<FilledButton>(buy).style!.backgroundColor!.resolve({}),
        AppColors.secondary,
      );
      expect(tester.getRect(cart).height, greaterThanOrEqualTo(48));
      expect(tester.getRect(buy).height, greaterThanOrEqualTo(48));
      expect(
        tester.getRect(cart).top,
        greaterThan(tester.getRect(find.text(product.name)).bottom),
      );
      expect(tester.getRect(buy).top, tester.getRect(cart).top);
      expect(tester.getRect(buy).left, greaterThan(tester.getRect(cart).right));
      await tester.tap(cart);
      await tester.pump();
      await tester.tap(buy);
      await tester.pump();
      expect(actions, ['cart', 'buy']);
      expect(opened, 0);
      expect(tester.takeException(), isNull);
    });
  }

  testWidgets('Pending quick action blocks duplicate taps on its card', (
    tester,
  ) async {
    final pending = Completer<void>();
    var added = 0;
    var bought = 0;
    await _pump(
      tester,
      ProductCard(
        product: product,
        onTap: () => fail('An order tap must not open the product'),
        onAddToCart: () {
          added++;
          return pending.future;
        },
        onBuyNow: () async => bought++,
      ),
      width: 92,
      height: 248,
    );
    final cart = find.byType(OutlinedButton);
    final buy = find.byType(FilledButton);
    await tester.tap(cart);
    await tester.pump();
    await tester.tap(cart);
    await tester.tap(buy);
    expect(added, 1);
    expect(bought, 0);
    pending.complete();
    await tester.pump();
    await tester.tap(buy);
    expect(bought, 1);
  });

  testWidgets('Reel link shows an action and opens the linked product', (
    tester,
  ) async {
    var opened = 0;
    await _pump(
      tester,
      ReelProductLink(productName: product.name, onTap: () => opened++),
      width: 180,
    );
    expect(find.text(product.name), findsOneWidget);
    await tester.tap(find.text('View product'));
    expect(opened, 1);
    expect(tester.takeException(), isNull);
  });

  testWidgets('Ordering actions stack at large text sizes and remain usable', (
    tester,
  ) async {
    final actions = <String>[];
    await _pump(
      tester,
      ProductOrderActions(
        onAddToCart: () => actions.add('cart'),
        onBuyNow: () => actions.add('buy'),
      ),
      width: 288,
      textScale: 2,
    );
    final cart = find.text('Add to Cart');
    final buy = find.text('Buy Now');
    expect(tester.getCenter(cart).dy, lessThan(tester.getCenter(buy).dy));
    await tester.tap(cart);
    await tester.tap(buy);
    expect(actions, ['cart', 'buy']);
    expect(tester.takeException(), isNull);
  });
}
