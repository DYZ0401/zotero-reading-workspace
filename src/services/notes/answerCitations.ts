import type { QuoteCitation } from "../../shared/types";

/** Convert runtime evidence marks using their real source metadata before note storage. */
export function noteReadyAnswer(
  text: string,
  quotes: QuoteCitation[] = [],
  libraryID: number,
): string {
  const byID = new Map(quotes.map((quote) => [quote.id, quote]));
  return text.replace(/\[\[(cite|quote):([^\]]+)\]\]/g, (_token, kind, ids) => {
    return String(ids)
      .split(",")
      .map((id) => {
        const quote = byID.get(id.trim());
        const item =
          quote && Zotero.Items.get(quote.itemId || quote.contextItemId || 0);
        const parent = item && (item.isRegularItem() ? item : item.parentItem);
        if (
          !quote ||
          !parent?.isRegularItem() ||
          parent.libraryID !== libraryID
        )
          return `[证据 ${id.trim()}：请回到原会话核验]`;
        const page =
          quote.pageHintLabel ||
          (Number.isInteger(quote.pageHintIndex)
            ? String(quote.pageHintIndex! + 1)
            : "");
        const locator = page && !/[{}\n\r;]/.test(page) ? ` page=${page}` : "";
        const citation = `{{cite item=${parent.key}${locator}}}`;
        return kind === "quote"
          ? `\n\n> ${quote.quoteText.replace(/\n/g, "\n> ")}\n\n${citation}`
          : citation;
      })
      .join(" ");
  });
}
