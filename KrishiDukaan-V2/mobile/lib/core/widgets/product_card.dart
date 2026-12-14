import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import '../constants/app_colors.dart';
import '../constants/app_text_styles.dart';
import '../models/catalog_model.dart';
import '../utils/currency_utils.dart';
import '../utils/geo_utils.dart';
import 'delivered_price_line.dart';
import 'price_tag.dart';

class ProductCard extends StatefulWidget {
  final CatalogModel product;
  final VoidCallback onTap;
  final Future<void> Function()? onAddToCart;
  final Future<void> Function()? onBuyNow;
  final String buyNowLabel;

  const ProductCard({
    super.key,
    required this.product,
    required this.onTap,
    this.onAddToCart,
    this.onBuyNow,
    this.buyNowLabel = 'Buy Now',
  });

  static const orderFooterExtent = 56.0;

  @override
  State<ProductCard> createState() => _ProductCardState();
}

class _ProductCardState extends State<ProductCard> {
  // Press-down scale gives every card tactile feedback — the single cheapest
  // "the app feels alive" win since ProductCard appears on every surface.
  bool _pressed = false;
  bool? _buying;

  CatalogModel get product => widget.product;

  @override
  Widget build(BuildContext context) {
    final addToCart = widget.onAddToCart;
    final buyNow = widget.onBuyNow;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Expanded(
          child: _buildCard(context, addToCart != null || buyNow != null),
        ),
        if (addToCart != null || buyNow != null)
          DecoratedBox(
            decoration: BoxDecoration(
              color: Colors.white,
              border: Border.all(color: AppColors.topBarBorder),
              borderRadius: const BorderRadius.vertical(
                bottom: Radius.circular(12),
              ),
            ),
            child: SizedBox(
              height: ProductCard.orderFooterExtent,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(4, 3, 4, 5),
                child: LayoutBuilder(
                  builder: (context, constraints) {
                    final wide = constraints.maxWidth >= 132;
                    final largeText =
                        MediaQuery.textScalerOf(context).scale(11) > 14;
                    final splitLabel =
                        !wide && (widget.buyNowLabel != 'Buy Now' || largeText);
                    const shape = RoundedRectangleBorder(
                      borderRadius: BorderRadius.all(Radius.circular(8)),
                    );
                    // Keep the button faces slim without shortening the tap targets.
                    const faceHeight = 36.0;
                    const density = VisualDensity(horizontal: -3);
                    return Row(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (addToCart != null)
                          Tooltip(
                            message: 'Add to Cart',
                            child: SizedBox(
                              width: wide ? 48 : 36,
                              child: OutlinedButton(
                                style: OutlinedButton.styleFrom(
                                  foregroundColor: AppColors.primary,
                                  backgroundColor: AppColors.primaryContainer
                                      .withValues(alpha: 0.35),
                                  side: BorderSide(
                                    color: AppColors.primary.withValues(
                                      alpha: 0.32,
                                    ),
                                  ),
                                  minimumSize: const Size(0, faceHeight),
                                  maximumSize: const Size(
                                    double.infinity,
                                    faceHeight,
                                  ),
                                  padding: EdgeInsets.zero,
                                  visualDensity: density,
                                  tapTargetSize: MaterialTapTargetSize.padded,
                                  shape: shape,
                                ),
                                onPressed: _buying == null
                                    ? () => _order(addToCart, buy: false)
                                    : null,
                                child: _buying == false
                                    ? _orderSpinner()
                                    : const Icon(
                                        Icons.add_shopping_cart,
                                        size: 17,
                                      ),
                              ),
                            ),
                          ),
                        if (addToCart != null && buyNow != null)
                          const SizedBox(width: 4),
                        if (buyNow != null)
                          Expanded(
                            child: FilledButton(
                              style: FilledButton.styleFrom(
                                backgroundColor: AppColors.secondary,
                                foregroundColor: AppColors.onSecondary,
                                minimumSize: const Size(0, faceHeight),
                                maximumSize: const Size(
                                  double.infinity,
                                  faceHeight,
                                ),
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 2,
                                  vertical: 2,
                                ),
                                visualDensity: density,
                                tapTargetSize: MaterialTapTargetSize.padded,
                                shape: shape,
                                textStyle: TextStyle(
                                  fontSize: wide ? 12 : 11,
                                  fontWeight: FontWeight.w800,
                                  height: 1.1,
                                ),
                              ),
                              onPressed: _buying == null
                                  ? () => _order(buyNow, buy: true)
                                  : null,
                              child: _buying == true
                                  ? _orderSpinner(label: widget.buyNowLabel)
                                  : FittedBox(
                                      fit: BoxFit.scaleDown,
                                      child: Text(
                                        splitLabel
                                            ? widget.buyNowLabel.replaceFirst(
                                                ' ',
                                                '\n',
                                              )
                                            : widget.buyNowLabel,
                                        semanticsLabel: widget.buyNowLabel,
                                        textAlign: TextAlign.center,
                                      ),
                                    ),
                            ),
                          ),
                      ],
                    );
                  },
                ),
              ),
            ),
          ),
      ],
    );
  }

  Widget _orderSpinner({String? label}) => SizedBox.square(
    dimension: 16,
    child: CircularProgressIndicator(strokeWidth: 2, semanticsLabel: label),
  );

  Future<void> _order(
    Future<void> Function() action, {
    required bool buy,
  }) async {
    if (_buying != null) return;
    setState(() => _buying = buy);
    try {
      await action();
    } finally {
      if (mounted) setState(() => _buying = null);
    }
  }

  Widget _buildCard(BuildContext context, bool hasFooter) {
    // The cheapest offer, struck against that same seller's own price —
    // never "lowest price × best discount", a price nobody actually sells at.
    final dp = product.displayPrice;
    final hasOffer = dp.hasOffer;

    return Semantics(
      button: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: widget.onTap,
        onTapDown: (_) => setState(() => _pressed = true),
        onTapUp: (_) => setState(() => _pressed = false),
        onTapCancel: () => setState(() => _pressed = false),
        child: LayoutBuilder(
          builder: (context, constraints) {
            final compact = constraints.maxWidth < 150;
            final radius = compact ? 12.0 : 14.0;
            final infoPadding = compact ? 8.0 : 10.0;

            return AnimatedScale(
              scale: _pressed ? 0.96 : 1.0,
              duration: const Duration(milliseconds: 110),
              curve: Curves.easeOut,
              child: Container(
                decoration: BoxDecoration(
                  color: Colors.white,
                  borderRadius: BorderRadius.vertical(
                    top: Radius.circular(radius),
                    bottom: Radius.circular(hasFooter ? 0 : radius),
                  ),
                  border: Border.all(color: AppColors.topBarBorder),
                  boxShadow: [
                    BoxShadow(
                      color: Colors.black.withValues(alpha: 0.04),
                      blurRadius: 8,
                      offset: const Offset(0, 2),
                    ),
                  ],
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    // Image (with corner offer ribbon)
                    Expanded(
                      child: Stack(
                        children: [
                          Positioned.fill(
                            child: ClipRRect(
                              borderRadius: BorderRadius.vertical(
                                top: Radius.circular(radius),
                              ),
                              child: product.hasImages
                                  ? Padding(
                                      padding: const EdgeInsets.all(6),
                                      child: CachedNetworkImage(
                                        memCacheWidth: compact ? 260 : 400,
                                        maxWidthDiskCache: compact ? 360 : 600,
                                        imageUrl: product.imageUrl,
                                        fit: BoxFit.contain,
                                        fadeInDuration: const Duration(
                                          milliseconds: 250,
                                        ),
                                        placeholder: (_, _) => Container(
                                          color: AppColors.surfaceVariant,
                                          child: Center(
                                            child: Icon(
                                              Icons.grass,
                                              size: compact ? 28 : 40,
                                              color: AppColors.primaryLight,
                                            ),
                                          ),
                                        ),
                                        errorWidget: (_, _, _) =>
                                            _placeholder(),
                                      ),
                                    )
                                  : _placeholder(),
                            ),
                          ),
                          if (hasOffer)
                            Positioned(
                              top: compact ? 6 : 8,
                              left: 0,
                              right: 6,
                              child: Align(
                                alignment: Alignment.centerLeft,
                                child: FittedBox(
                                  fit: BoxFit.scaleDown,
                                  child: Container(
                                    padding: EdgeInsets.symmetric(
                                      horizontal: compact ? 6 : 8,
                                      vertical: 3,
                                    ),
                                    decoration: const BoxDecoration(
                                      color: Color(0xFF16A34A),
                                      borderRadius: BorderRadius.only(
                                        topRight: Radius.circular(6),
                                        bottomRight: Radius.circular(6),
                                      ),
                                    ),
                                    child: Row(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        Icon(
                                          Icons.local_offer,
                                          size: compact ? 9 : 10,
                                          color: Colors.white,
                                        ),
                                        const SizedBox(width: 3),
                                        Text(
                                          '${dp.pct}% OFF',
                                          style: TextStyle(
                                            color: Colors.white,
                                            fontSize: compact ? 9 : 10,
                                            fontWeight: FontWeight.w800,
                                          ),
                                        ),
                                      ],
                                    ),
                                  ),
                                ),
                              ),
                            ),
                        ],
                      ),
                    ),
                    // Info
                    Padding(
                      padding: EdgeInsets.all(infoPadding),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          // Category badge
                          Container(
                            padding: EdgeInsets.symmetric(
                              horizontal: compact ? 5 : 6,
                              vertical: 2,
                            ),
                            decoration: BoxDecoration(
                              color: AppColors.primaryContainer.withValues(
                                alpha: 0.5,
                              ),
                              borderRadius: BorderRadius.circular(4),
                            ),
                            child: Text(
                              product.category,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: AppTextStyles.caption.copyWith(
                                color: AppColors.primary,
                                fontWeight: FontWeight.w600,
                                fontSize: compact ? 9 : 11,
                              ),
                            ),
                          ),
                          SizedBox(height: compact ? 4 : 6),
                          // Name
                          Text(
                            product.name,
                            style: AppTextStyles.bodyMedium.copyWith(
                              fontSize: compact ? 12 : 14,
                            ),
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                          ),
                          SizedBox(height: compact ? 4 : 6),
                          if (compact)
                            FittedBox(
                              fit: BoxFit.scaleDown,
                              child: Text(
                                CurrencyUtils.format(dp.price),
                                style: AppTextStyles.price.copyWith(
                                  fontSize: 13,
                                  color: AppColors.onSurface,
                                ),
                              ),
                            )
                          else
                            PriceTag(value: dp),
                          SizedBox(height: compact ? 2 : 4),
                          // Delivered to the shopper's pincode ("₹532
                          // delivered · by Sat, 21 Nov") once known; until
                          // then, and without a pincode, the nearest store.
                          DeliveredPriceLine(
                            product: product,
                            fontSize: compact ? 9 : 11,
                            fallback: Row(
                              children: [
                                Icon(
                                  Icons.near_me_outlined,
                                  size: compact ? 10 : 12,
                                  color: AppColors.onSurfaceVariant,
                                ),
                                const SizedBox(width: 4),
                                Expanded(
                                  child: Text(
                                    product.nearestStoreDistanceKm != null
                                        ? '${GeoUtils.formatDistance(product.nearestStoreDistanceKm!)} away'
                                        : 'Nearby store',
                                    style: AppTextStyles.caption.copyWith(
                                      fontSize: compact ? 9 : 11,
                                    ),
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                                if (product.rating != null && !compact) ...[
                                  const SizedBox(width: 6),
                                  const Icon(
                                    Icons.star,
                                    size: 12,
                                    color: AppColors.secondary,
                                  ),
                                  const SizedBox(width: 2),
                                  Text(
                                    product.rating!.toStringAsFixed(1),
                                    style: AppTextStyles.caption,
                                  ),
                                ],
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            );
          },
        ),
      ),
    );
  }

  Widget _placeholder() => Container(
    color: AppColors.surfaceVariant,
    child: const Center(
      child: Icon(Icons.grass, size: 40, color: AppColors.primaryLight),
    ),
  );
}
