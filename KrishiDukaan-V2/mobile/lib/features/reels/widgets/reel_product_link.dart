import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';

class ReelProductLink extends StatelessWidget {
  const ReelProductLink({
    super.key,
    required this.onTap,
    this.productName,
    this.imageUrl,
  });

  final VoidCallback onTap;
  final String? productName;
  final String? imageUrl;

  @override
  Widget build(BuildContext context) {
    final name = productName?.trim() ?? '';
    final url = imageUrl?.trim() ?? '';
    const icon = Icon(Icons.shopping_bag_outlined, size: 17);
    return ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 260),
      child: Material(
        color: const Color(0xE6192420),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(12),
          side: const BorderSide(color: Colors.white24),
        ),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: IconTheme(
            data: const IconThemeData(color: Colors.white),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(8, 7, 8, 7),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  ClipRRect(
                    borderRadius: BorderRadius.circular(6),
                    child: ColoredBox(
                      color: Colors.white12,
                      child: SizedBox.square(
                        dimension: 32,
                        child: url.isEmpty
                            ? icon
                            : CachedNetworkImage(
                                imageUrl: url,
                                memCacheWidth: 120,
                                fit: BoxFit.cover,
                                placeholder: (_, _) => icon,
                                errorWidget: (_, _, _) => icon,
                              ),
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Flexible(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'View product',
                          style: TextStyle(
                            color: Colors.white,
                            fontSize: 12,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        if (name.isNotEmpty)
                          Text(
                            name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              color: Colors.white70,
                              fontSize: 11,
                            ),
                          ),
                      ],
                    ),
                  ),
                  const SizedBox(width: 4),
                  const Icon(Icons.chevron_right_rounded, size: 17),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
