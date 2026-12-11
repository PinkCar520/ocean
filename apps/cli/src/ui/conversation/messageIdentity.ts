/** Session-local identities for immutable message objects, independent of their array positions. */
export function createMessageIdentity<T extends object>(): (messages: readonly T[]) => string[] {
  const identities = new WeakMap<T, number>();
  let next = 0;
  return messages => {
    const occurrences = new Map<T, number>();
    return messages.map(message => {
      let identity = identities.get(message);
      if (identity === undefined) {
        identity = ++next;
        identities.set(message, identity);
      }
      const occurrence = occurrences.get(message) ?? 0;
      occurrences.set(message, occurrence + 1);
      return `message:${identity}:${occurrence}`;
    });
  };
}
