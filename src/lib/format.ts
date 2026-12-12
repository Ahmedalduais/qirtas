/**
 * Number formatting for the interface.
 *
 * `Number#toLocaleString()` follows the WebView locale, so on Arabic Windows it
 * renders Arabic-Indic digits (٠١٢٣). Token counters, turn counts and sizes are
 * read by developers, so they always use Latin digits regardless of language.
 */
const numberFormatter = new Intl.NumberFormat("en-US");

export function formatNumber(value: number): string {
  return Number.isFinite(value) ? numberFormatter.format(value) : "0";
}
