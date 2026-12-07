/** One action set for the native popup and the read-only translated reader. */
export function selectionActions(translated: boolean): Array<[string, string]> {
  return [
    ["翻译", "translate"],
    ["提问", "ask"],
    ["摘录", "note"],
    [translated ? "查看原文" : "查看译文", "locate"],
  ];
}
