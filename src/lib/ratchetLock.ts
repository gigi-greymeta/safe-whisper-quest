// Serialises work on each contact's Double Ratchet state, and processes each relay message once.
//
// Every send and every receive reads a contact's ratchet state, awaits the crypto, then saves the
// new state. Without a lock, two of these for the same contact can overlap: a read receipt going
// out while a message comes in, two arrival paths (live subscription and catch-up) at once, or a
// message sent while a typing signal is encrypted. The later save then overwrites the other's
// progress, the next message from that contact no longer decrypts, and it is dropped as a broken
// session. Holding the lock only around read → crypto → save keeps everything else concurrent.

const tails = new Map<string, Promise<unknown>>();

/**
 * Runs `work` after any earlier work for the same contact has finished, and holds later work until
 * this finishes. Must not be nested for the same contact (it would wait for itself).
 */
export function withRatchetLock<T>(contactId: string, work: () => Promise<T>): Promise<T> {
  const previous = tails.get(contactId) ?? Promise.resolve();
  const run = previous.then(work, work);
  const tail = run.then(
    () => undefined,
    () => undefined
  );
  tails.set(contactId, tail);
  void tail.then(() => {
    if (tails.get(contactId) === tail) tails.delete(contactId);
  });
  return run;
}

const inFlight = new Set<string>();

/**
 * Handles a relay message once, however many arrival paths deliver it. Returns false without
 * running `work` when the message was already handled (`isSeen`) or another path is handling it
 * right now. `work` should mark the message seen before it returns, so no path can slip in
 * between. A message whose `work` throws is released, so a later delivery can retry it.
 */
export async function receiveOnce(messageId: string, isSeen: (id: string) => boolean, work: () => Promise<void>): Promise<boolean> {
  if (inFlight.has(messageId) || isSeen(messageId)) return false;
  inFlight.add(messageId);
  try {
    await work();
    return true;
  } finally {
    inFlight.delete(messageId);
  }
}
