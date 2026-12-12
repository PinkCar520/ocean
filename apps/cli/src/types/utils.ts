/**
 * Ocean-authored type reconstruction, not recovered original source.
 * Evidence: Tool.ts, state/AppStateStore.ts, utils/messages.ts,
 * utils/messages/mappers.ts, utils/messageQueueManager.ts and task consumers.
 */
export type DeepImmutable<T> =
  T extends (...args: infer _Args) => infer _Return ? T :
  T extends ReadonlyMap<infer K, infer V> ? ReadonlyMap<DeepImmutable<K>, DeepImmutable<V>> :
  T extends ReadonlySet<infer V> ? ReadonlySet<DeepImmutable<V>> :
  T extends object ? { readonly [K in keyof T]: DeepImmutable<T[K]> } : T;

/** Every ordering of a finite union; each member appears exactly once. */
export type Permutations<T, Member = T> =
  [T] extends [never] ? [] :
  Member extends T ? [Member, ...Permutations<Exclude<T, Member>>] : never;
