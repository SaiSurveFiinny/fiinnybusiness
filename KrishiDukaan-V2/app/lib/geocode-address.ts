import { cleanAddressLine } from "../../functions/src/shipping/pure";

/**
 * The reverse-geocode result to fill an address form from. Google lists a
 * bare Plus Code ("QR75+PM6, Kajla, Maharashtra 431213") first where it has
 * no street data, and saving it made couriers print "QR75+PM6" as the shop's
 * pickup address (Dec 2026). Prefer a real address result, and never keep
 * the Plus Code in the text.
 */
export function bestAddressResult<T extends { types?: string[]; formatted_address?: string }>(
  results: T[] | null | undefined,
): T | undefined {
  if (!results?.length) return undefined;
  const pick = results.find((r) => !r.types?.includes("plus_code")) ?? results[0]!;
  return pick.formatted_address === undefined
    ? pick
    : { ...pick, formatted_address: cleanAddressLine(pick.formatted_address) };
}
