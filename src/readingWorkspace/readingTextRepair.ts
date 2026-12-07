/** Recover OCR/punctuation artefacts only when the native source confirms the reading. */
export function repairedReadingText(text: string, source = ""): string {
  const scientific =
    /(?<![A-Za-z0-9_.])((?:\d+(?:\.\d+)?|\.\d+))[eE]([+\-−]?\d+)(?![A-Za-z0-9_]|\.\d)/g;
  const numericKey = (coefficient: string, exponent: string) => {
    const normalized = exponent.replace("−", "-"),
      digits = normalized.replace(/^[+-]/, "").replace(/^0+(?=\d)/, "");
    return `${coefficient.startsWith(".") ? "0" : ""}${coefficient}e${normalized.startsWith("-") && digits !== "0" ? "-" : ""}${digits}`;
  };
  const evidence = new Set(
    Array.from(source.matchAll(scientific), (m) => numericKey(m[1], m[2])),
  );
  let result = text.replace(
    /\$\s*\^\s*\{\s*([a-z])\s*\)\s*\}\s*\$/gi,
    (all, letter) => (source.includes(`${letter})`) ? `${letter})` : all),
  );
  for (const number of source.match(/\b\d{1,3}(?:,\s?\d{3})+\b/g) || []) {
    const comma = number.replace(/\s/g, "");
    result = result.replaceAll(comma.replaceAll(",", "、"), comma);
  }
  return result
    .split(/(\$\$[\s\S]*?\$\$|\$[^$\n]+\$|`[^`]*`|<[^>]*>)/g)
    .map((part) => {
      if (part.startsWith("$") && !part.startsWith("$$")) {
        let math = part.slice(1, -1);
        if (!source) return part;
        const greek = /\\[A-Za-z]+|[_^]/.test(math);
        if (greek) math = math.replace(/\s*[.,]\s*$/, "");
        if (
          /\\mu\s*\)\s*$/.test(math) &&
          source.includes("μ") &&
          (math.match(/\)/g)?.length || 0) > (math.match(/\(/g)?.length || 0)
        )
          math = math.replace(/\s*\)\s*$/, "");
        const spelled = math.replace(
          /\\(?:mathbf|mathrm|mathit|dot)\b|[{}\s]/g,
          "",
        );
        const fold = (s: string) =>
          s
            .replace(/[’']/g, "")
            .replace(/\s/g, "")
            .replace(/[Il1]/g, "1")
            .toLowerCase();
        for (const phrase of source.match(/[A-Za-z]+\d+[’']s\s+[A-Z]{2,}/g) ||
          [])
          if (fold(spelled) === fold(phrase)) return phrase;
        return `$${math}$`;
      }
      if (/^(?:\$|`|<)/.test(part)) return part;
      return part.replace(scientific, (all, coefficient, exponent) =>
        evidence.has(numericKey(coefficient, exponent))
          ? `$${coefficient}\\times 10^{${exponent.replace("−", "-")}}$`
          : all,
      );
    })
    .join("");
}
