import { describe, it, expect } from "vitest";
import { receiveOnce, withRatchetLock } from "@/lib/ratchetLock";

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

describe("withRatchetLock", () => {
  it("runs work for one contact one at a time, in order, so no save overwrites another", async () => {
    // A stand-in for ratchet state: read, await crypto, save. Overlapping runs would lose updates.
    let state = 0;
    const step = () =>
      withRatchetLock("alice", async () => {
        const read = state;
        await tick();
        state = read + 1;
        return state;
      });
    const results = await Promise.all([step(), step(), step(), step()]);
    expect(state).toBe(4);
    expect(results).toEqual([1, 2, 3, 4]);
  });

  it("lets different contacts proceed at the same time", async () => {
    const order: string[] = [];
    await Promise.all([
      withRatchetLock("a", async () => { order.push("a start"); await tick(10); order.push("a end"); }),
      withRatchetLock("b", async () => { order.push("b start"); await tick(1); order.push("b end"); }),
    ]);
    expect(order.indexOf("b end")).toBeLessThan(order.indexOf("a end"));
  });

  it("keeps going after a failed run", async () => {
    await expect(withRatchetLock("c", async () => { throw new Error("bad message"); })).rejects.toThrow("bad message");
    await expect(withRatchetLock("c", async () => "next")).resolves.toBe("next");
  });
});

describe("receiveOnce", () => {
  it("handles a message once when two arrival paths deliver it together", async () => {
    const seen = new Set<string>();
    let processed = 0;
    const deliver = () =>
      receiveOnce("msg-1", (id) => seen.has(id), async () => {
        await tick();
        processed++;
        seen.add("msg-1");
      });
    const outcomes = await Promise.all([deliver(), deliver()]);
    expect(processed).toBe(1);
    expect(outcomes.sort()).toEqual([false, true]);
    expect(await deliver()).toBe(false);
  });

  it("releases a message whose processing failed, so a later delivery can retry", async () => {
    await expect(receiveOnce("msg-2", () => false, async () => { throw new Error("relay hiccup"); })).rejects.toThrow();
    expect(await receiveOnce("msg-2", () => false, async () => {})).toBe(true);
  });
});
