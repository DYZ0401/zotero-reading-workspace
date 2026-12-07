/** Share the managed native listener instead of competing for its plugin ID. */
const listeners = new Set<(event: any) => boolean | void>();

export function subscribeReaderSelection(
  listener: (event: any) => boolean | void,
) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function publishReaderSelection(event: any): boolean {
  let handled = false;
  for (const listener of listeners) {
    try {
      if (listener(event) === true) handled = true;
    } catch (error) {
      Zotero.logError(error as Error);
    }
  }
  return handled;
}
