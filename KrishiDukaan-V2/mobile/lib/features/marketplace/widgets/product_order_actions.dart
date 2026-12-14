import 'package:flutter/material.dart';

import '../../../core/constants/app_colors.dart';

class ProductOrderActions extends StatelessWidget {
  const ProductOrderActions({
    super.key,
    required this.onAddToCart,
    required this.onBuyNow,
  });

  final VoidCallback onAddToCart;
  final VoidCallback onBuyNow;

  @override
  Widget build(BuildContext context) {
    const shape = RoundedRectangleBorder(
      borderRadius: BorderRadius.all(Radius.circular(12)),
    );
    const textStyle = TextStyle(fontSize: 14, fontWeight: FontWeight.w700);
    final cart = OutlinedButton(
      onPressed: onAddToCart,
      style: OutlinedButton.styleFrom(
        foregroundColor: AppColors.primary,
        side: const BorderSide(color: AppColors.primary),
        shape: shape,
        minimumSize: const Size(0, 48),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        textStyle: textStyle,
      ),
      child: const Text('Add to Cart', textAlign: TextAlign.center),
    );
    final buy = FilledButton(
      onPressed: onBuyNow,
      style: FilledButton.styleFrom(
        backgroundColor: AppColors.primary,
        foregroundColor: AppColors.onPrimary,
        shape: shape,
        minimumSize: const Size(0, 48),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        textStyle: textStyle,
      ),
      child: const Text('Buy Now', textAlign: TextAlign.center),
    );

    return LayoutBuilder(
      builder: (context, constraints) {
        final scaledLabel = MediaQuery.textScalerOf(context).scale(14);
        if (constraints.maxWidth < 58 + 13 * scaledLabel) {
          return Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [cart, const SizedBox(height: 6), buy],
          );
        }
        return Row(
          children: [
            Expanded(child: cart),
            const SizedBox(width: 10),
            Expanded(child: buy),
          ],
        );
      },
    );
  }
}
