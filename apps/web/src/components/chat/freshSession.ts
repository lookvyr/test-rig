import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/unstable/reactivity";

import { appAtomRegistry } from "../../rpc/atomRegistry";

// Intent is per chat and local to this window. Never reset a conversation merely by
// opening a draft or reloading the app. A late success can only consume its own arm.
const arms = Atom.make<ReadonlyMap<string, symbol>>(new Map()).pipe(Atom.keepAlive);

export function armFreshSession(key: string) {
  const token = Symbol(key);
  appAtomRegistry.set(arms, new Map(appAtomRegistry.get(arms)).set(key, token));
  return token;
}

export function disarmFreshSession(key: string, token: symbol) {
  const current = appAtomRegistry.get(arms);
  if (current.get(key) !== token) return;
  const next = new Map(current);
  next.delete(key);
  appAtomRegistry.set(arms, next);
}

export function readFreshSession(key: string) {
  return appAtomRegistry.get(arms).get(key);
}

export function useFreshSession(key: string) {
  return useAtomValue(arms).get(key);
}
