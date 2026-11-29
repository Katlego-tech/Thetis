// The relay's RPC port: the cached chain time (29 Nov: open command pages polled two RPC calls
// every 2 s and exceeded a public RPC's per-method limit) and the retry of a refused read. The RPC
// client is replaced by a counting fake, and time by fake timers; waits and times are literals.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => ({
  slot: (() => Promise.resolve(0n)) as () => Promise<unknown>,
  blockTime: ((_slot: unknown) => Promise.resolve(0n)) as (slot: unknown) => Promise<unknown>,
  blockHeight: (() => Promise.resolve(0n)) as () => Promise<unknown>,
}));

vi.mock("@solana/kit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@solana/kit")>()),
  createSolanaRpc: () => ({
    getSlot: () => ({ send: () => rpc.slot() }),
    getBlockTime: (slot: unknown) => ({ send: () => rpc.blockTime(slot) }),
    getBlockHeight: () => ({ send: () => rpc.blockHeight() }),
  }),
}));

import { ChainUnavailableError, rpcChain } from "../src/commands/chain.ts";

const START = Date.parse("2026-11-29T10:00:00.000Z");
/** A block time (unix seconds) the fake chain reports; any value would do. */
const BLOCK_TIME = 1_795_000_000n;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A fake chain that counts its reads and answers from queues, the last answer repeating. */
function countingChain(options: { times?: bigint[]; slots?: bigint[] } = {}) {
  const reads = { slot: 0, blockTime: 0, slotsAsked: [] as unknown[] };
  const times = options.times ?? [BLOCK_TIME];
  const slots = options.slots ?? [42n];
  rpc.slot = async () => {
    const answer = slots[Math.min(reads.slot, slots.length - 1)];
    reads.slot += 1;
    return answer;
  };
  rpc.blockTime = async (slot) => {
    reads.slotsAsked.push(slot);
    const answer = times[Math.min(reads.blockTime, times.length - 1)];
    reads.blockTime += 1;
    return answer;
  };
  return reads;
}

describe("chainTime's cache", () => {
  it("reads the slot and its block time once, then advances the reading by whole elapsed seconds", async () => {
    const reads = countingChain();
    const chain = rpcChain("https://rpc.invalid");
    expect(await chain.chainTime()).toBe(BLOCK_TIME);
    expect(reads).toMatchObject({ slot: 1, blockTime: 1, slotsAsked: [42n] });

    await vi.advanceTimersByTimeAsync(999);
    expect(await chain.chainTime()).toBe(BLOCK_TIME);
    await vi.advanceTimersByTimeAsync(1); // 1,000 ms since the read
    expect(await chain.chainTime()).toBe(BLOCK_TIME + 1n);
    await vi.advanceTimersByTimeAsync(2_400); // 3,400 ms
    expect(await chain.chainTime()).toBe(BLOCK_TIME + 3n);
    await vi.advanceTimersByTimeAsync(1_599); // 4,999 ms
    expect(await chain.chainTime()).toBe(BLOCK_TIME + 4n);
    expect(reads).toMatchObject({ slot: 1, blockTime: 1 });
  });

  it("reads again once 5 s have passed, and caches the new reading", async () => {
    const reads = countingChain({ times: [BLOCK_TIME, BLOCK_TIME + 100n], slots: [42n, 50n] });
    const chain = rpcChain("https://rpc.invalid");
    expect(await chain.chainTime()).toBe(BLOCK_TIME);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await chain.chainTime()).toBe(BLOCK_TIME + 100n);
    expect(reads).toMatchObject({ slot: 2, blockTime: 2, slotsAsked: [42n, 50n] });

    await vi.advanceTimersByTimeAsync(2_000);
    expect(await chain.chainTime()).toBe(BLOCK_TIME + 102n);
    expect(reads).toMatchObject({ slot: 2, blockTime: 2 });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await chain.chainTime()).toBe(BLOCK_TIME + 100n);
    expect(reads).toMatchObject({ slot: 3, blockTime: 3 });
  });

  it("is not shared between two ports", async () => {
    const reads = countingChain();
    await rpcChain("https://rpc.invalid").chainTime();
    await rpcChain("https://rpc.invalid").chainTime();
    expect(reads).toMatchObject({ slot: 2, blockTime: 2 });
  });

  it("serves calls made while a read is in flight from that one read", async () => {
    const reads = countingChain();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const answer = rpc.slot;
    rpc.slot = async () => {
      await gate;
      return answer();
    };
    const chain = rpcChain("https://rpc.invalid");
    const calls = [chain.chainTime(), chain.chainTime(), chain.chainTime()];
    await vi.advanceTimersByTimeAsync(300);
    expect(reads.slot).toBe(0);
    release();
    expect(await Promise.all(calls)).toStrictEqual([BLOCK_TIME, BLOCK_TIME, BLOCK_TIME]);
    expect(reads).toMatchObject({ slot: 1, blockTime: 1 });
  });

  it("rejects every waiter when the read fails, and the next call reads again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const reads = countingChain();
    const slot = rpc.slot;
    let failing = true;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    rpc.slot = async () => {
      await gate;
      if (failing) {
        reads.slot += 1;
        throw new Error("HTTP error (400): bad request");
      }
      return slot();
    };
    const chain = rpcChain("https://rpc.invalid");
    const waiters = [chain.chainTime(), chain.chainTime(), chain.chainTime()].map((call) =>
      expect(call).rejects.toBeInstanceOf(ChainUnavailableError),
    );
    release();
    await Promise.all(waiters);
    expect(reads.slot).toBe(1);

    failing = false;
    expect(await chain.chainTime()).toBe(BLOCK_TIME);
    expect(reads.slot).toBe(2);
    expect(reads.blockTime).toBe(1);
  });

  it("is not poisoned by a block time that is missing: every waiter rejects and the next call reads both again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const reads = { slot: 0, blockTime: 0 };
    let answered: bigint | null = null;
    rpc.slot = async () => {
      reads.slot += 1;
      return 5n;
    };
    rpc.blockTime = async () => {
      reads.blockTime += 1;
      return answered;
    };
    const chain = rpcChain("https://rpc.invalid");
    const calls = [chain.chainTime(), chain.chainTime()].map((call) =>
      expect(call).rejects.toBeInstanceOf(ChainUnavailableError),
    );
    await Promise.all(calls);
    expect(reads).toStrictEqual({ slot: 1, blockTime: 1 });

    answered = BLOCK_TIME;
    expect(await chain.chainTime()).toBe(BLOCK_TIME);
    expect(reads).toStrictEqual({ slot: 2, blockTime: 2 });
    // And that reading is cached.
    expect(await chain.chainTime()).toBe(BLOCK_TIME);
    expect(reads).toStrictEqual({ slot: 2, blockTime: 2 });
  });
});

/** A block-height read that fails with each message in turn, then answers `answer`. */
function heightFailing(messages: string[], answer = 123n) {
  const state = { attempts: 0 };
  rpc.blockHeight = async () => {
    const message = messages[state.attempts];
    state.attempts += 1;
    if (message !== undefined) throw new Error(message);
    return answer;
  };
  return state;
}

describe("a refused read is retried only when the RPC is busy", () => {
  it("retries HTTP 429 after 500 ms and succeeds on the second attempt", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const state = heightFailing(["HTTP error (429): Too Many Requests"]);
    const chain = rpcChain("https://rpc.invalid");
    const result = chain.blockHeight();
    await vi.advanceTimersByTimeAsync(499);
    expect(state.attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBe(123n);
    expect(state.attempts).toBe(2);
  });

  it("ends in ChainUnavailableError after exactly three attempts, waiting 500 ms then 1,500 ms", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const state = heightFailing(Array(5).fill("HTTP error (429): Too Many Requests"));
    const chain = rpcChain("https://rpc.invalid");
    const result = chain.blockHeight();
    const refused = expect(result).rejects.toMatchObject({
      name: "ChainUnavailableError",
      message: "CHAIN_UNAVAILABLE",
    });
    expect(state.attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(state.attempts).toBe(2);
    await vi.advanceTimersByTimeAsync(1_499);
    expect(state.attempts).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    await refused;
    expect(state.attempts).toBe(3);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.attempts).toBe(3);
  });

  it("succeeds on the third attempt after two 429s", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const state = heightFailing([
      "HTTP error (429): Too Many Requests",
      "HTTP error (429): Too Many Requests",
    ]);
    const result = rpcChain("https://rpc.invalid").blockHeight();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await result).toBe(123n);
    expect(state.attempts).toBe(3);
  });

  it.each([
    "HTTP error (503): Service Unavailable",
    "HTTP error (500): Internal Server Error",
    "HTTP error (504): Gateway Timeout",
  ])("retries %s", async (message) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const state = heightFailing([message]);
    const result = rpcChain("https://rpc.invalid").blockHeight();
    await vi.advanceTimersByTimeAsync(500);
    expect(await result).toBe(123n);
    expect(state.attempts).toBe(2);
  });

  it.each([
    "no block time for slot 5",
    "HTTP error (400): Bad Request",
    "HTTP error (404): Not Found",
    "HTTP error (403): Forbidden",
    "The operation was aborted due to timeout",
    "fetch failed",
  ])("does not retry %s: one attempt, then ChainUnavailableError", async (message) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const state = heightFailing([message, message, message]);
    const result = rpcChain("https://rpc.invalid").blockHeight();
    const refused = expect(result).rejects.toBeInstanceOf(ChainUnavailableError);
    await vi.advanceTimersByTimeAsync(10_000);
    await refused;
    expect(state.attempts).toBe(1);
  });

  it("reads a thrown string as its text, so a string naming a 429 is retried", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let attempts = 0;
    rpc.blockHeight = async () => {
      attempts += 1;
      throw "HTTP error (429)";
    };
    const result = rpcChain("https://rpc.invalid").blockHeight();
    const refused = expect(result).rejects.toBeInstanceOf(ChainUnavailableError);
    await vi.advanceTimersByTimeAsync(2_000);
    await refused;
    expect(attempts).toBe(3);
  });

  it("keeps the last error as the cause", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    heightFailing(["HTTP error (400): first"]);
    const error = await rpcChain("https://rpc.invalid")
      .blockHeight()
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ChainUnavailableError);
    expect(((error as Error).cause as Error).message).toBe("HTTP error (400): first");
  });
});

describe("the warning for a failed read", () => {
  it("replaces a URL in the message with <url>, for a retried read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    heightFailing([
      "HTTP error (429): request to https://devnet.example.invalid/rpc?api-key=SECRET123 refused",
    ]);
    const result = rpcChain("https://rpc.invalid").blockHeight();
    await vi.advanceTimersByTimeAsync(500);
    await result;
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("RPC call failed", {
      attempt: 1,
      retrying: true,
      message: "HTTP error (429): request to <url> refused",
    });
  });

  it("replaces every URL, http as well as https, for a read that is not retried", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    heightFailing(["HTTP error (400): http://a.invalid/x?k=1 and https://b.invalid/y?k=2 failed"]);
    await rpcChain("https://rpc.invalid")
      .blockHeight()
      .catch(() => {});
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("RPC call failed", {
      attempt: 1,
      retrying: false,
      message: "HTTP error (400): <url> and <url> failed",
    });
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/invalid|k=1|k=2/);
  });

  it("logs each attempt with its number, the last one as not retrying", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    heightFailing(Array(3).fill("HTTP error (429): Too Many Requests"));
    const result = rpcChain("https://rpc.invalid").blockHeight();
    const refused = expect(result).rejects.toBeInstanceOf(ChainUnavailableError);
    await vi.advanceTimersByTimeAsync(2_000);
    await refused;
    expect(warn.mock.calls.map(([, detail]) => detail)).toStrictEqual([
      { attempt: 1, retrying: true, message: "HTTP error (429): Too Many Requests" },
      { attempt: 2, retrying: true, message: "HTTP error (429): Too Many Requests" },
      { attempt: 3, retrying: false, message: "HTTP error (429): Too Many Requests" },
    ]);
  });
});
