// differsOnlyInComputePrice (29 Nov: Solflare kept the relay's SetComputeUnitPrice and rewrote
// 1 micro-lamport to 100,000): true only when the returned message is the issued one with nothing
// changed but the price value, and that value is at most 200,000. Messages are altered with the
// kit codec directly; every expected value is a literal. Every key here is a throwaway.
import {
  AccountRole,
  type Address,
  generateKeyPairSigner,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getTransactionDecoder,
  type Instruction,
} from "@solana/kit";
import { THETIS_PROGRAM_ADDRESS } from "@thetis/contracts";
import { describe, expect, it } from "vitest";
import {
  COMPUTE_UNIT_PRICE_MICRO_LAMPORTS,
  commandInstructions,
  differsOnlyInComputePrice,
  MAX_WALLET_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS,
} from "../src/commands/compile.ts";
import { sharedMessageInstruction } from "../src/commands/ed25519.ts";
import { COMPUTE_BUDGET, computeShape, issued } from "./compute-price.ts";

const sponsor = (await generateKeyPairSigner()).address;
const wallet = (await generateKeyPairSigner()).address;
const protocol = (await generateKeyPairSigner()).address;
const other = (await generateKeyPairSigner()).address;
const stranger = (await generateKeyPairSigner()).address;

function thetis(): Instruction {
  return {
    programAddress: THETIS_PROGRAM_ADDRESS,
    accounts: [
      { address: sponsor, role: AccountRole.WRITABLE_SIGNER },
      { address: protocol, role: AccountRole.READONLY },
      { address: wallet, role: AccountRole.READONLY_SIGNER },
      { address: other, role: AccountRole.WRITABLE },
    ],
    data: Uint8Array.from([7, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]),
  };
}

type Compiled = {
  header: unknown;
  staticAccounts: Address[];
  lifetimeToken: string;
  instructions: { programAddressIndex: number; accountIndices?: number[]; data?: Uint8Array }[];
  addressTableLookups?: { lookupTableAddress: Address; writableIndexes: number[] }[];
};

function messageBytes(wire: string): Uint8Array {
  return new Uint8Array(
    getTransactionDecoder().decode(getBase64Encoder().encode(wire)).messageBytes,
  );
}

/** The wire's message with `change` applied to a copy of its decoded form, re-encoded. */
function altered(bytes: Uint8Array, change: (message: Compiled) => void): Uint8Array {
  const message = structuredClone(
    getCompiledTransactionMessageDecoder().decode(bytes) as unknown as Compiled,
  );
  change(message);
  return new Uint8Array(getCompiledTransactionMessageEncoder().encode(message as never));
}

/** SetComputeUnitPrice data: the discriminator 3, then the price as a little-endian u64. */
function priceData(microLamports: bigint): Uint8Array {
  const data = new Uint8Array(9);
  data[0] = 3;
  new DataView(data.buffer).setBigUint64(1, microLamports, true);
  return data;
}

const ISSUED = messageBytes(issued(commandInstructions(thetis(), null), sponsor, [other]).wire);
// [limit, price (1), Thetis]
const PRICE_AT = 1;
const budgetIndex = (message: Compiled) =>
  message.staticAccounts.indexOf(COMPUTE_BUDGET as Address);

const withPrice = (microLamports: bigint, bytes = ISSUED) =>
  altered(bytes, (m) => {
    const price = m.instructions[PRICE_AT];
    if (price) price.data = priceData(microLamports);
  });

describe("the fixture", () => {
  it("is [limit, price of 1 micro-lamport, Thetis], and the codec round-trips it byte for byte", () => {
    expect(COMPUTE_UNIT_PRICE_MICRO_LAMPORTS).toBe(1n);
    expect(MAX_WALLET_COMPUTE_UNIT_PRICE_MICRO_LAMPORTS).toBe(200_000n);
    const shape = computeShape(issued(commandInstructions(thetis(), null), sponsor, [other]).wire);
    expect(shape.prices).toStrictEqual([{ index: 1, microLamports: 1n }]);
    expect(shape.programs).toHaveLength(3);
    expect(Buffer.from(altered(ISSUED, () => {})).equals(Buffer.from(ISSUED))).toBe(true);
    expect(Buffer.from(withPrice(1n)).equals(Buffer.from(ISSUED))).toBe(true);
  });
});

describe("a price change alone", () => {
  it.each([0n, 2n, 100_000n, 199_999n, 200_000n])(
    "is accepted at %s micro-lamports, up to and including the 200,000 cap",
    (price) => {
      expect(differsOnlyInComputePrice(ISSUED, withPrice(price))).toBe(true);
    },
  );

  it.each([200_001n, 200_002n, 1_000_000n, 2n ** 32n, 2n ** 63n, 2n ** 64n - 1n])(
    "is refused at %s micro-lamports, above the cap",
    (price) => {
      expect(differsOnlyInComputePrice(ISSUED, withPrice(price))).toBe(false);
    },
  );

  it("is accepted when the issued price was already a wallet's, and the return goes back to the cap", () => {
    const raised = withPrice(150_000n);
    expect(differsOnlyInComputePrice(raised, withPrice(200_000n))).toBe(true);
    expect(differsOnlyInComputePrice(raised, withPrice(200_001n))).toBe(false);
  });
});

/** Each way a wallet could change something other than the price. `change` is applied to the
 * issued message, on its own and together with a within-cap price rise. */
const OTHER_CHANGES: [string, (message: Compiled) => void][] = [
  [
    "a static account key swapped (the protocol)",
    (m) => {
      const at = m.staticAccounts.indexOf(protocol);
      expect(at).toBeGreaterThan(0);
      m.staticAccounts[at] = stranger;
    },
  ],
  [
    "the fee payer swapped",
    (m) => {
      m.staticAccounts[0] = stranger;
    },
  ],
  [
    "the program of the Thetis instruction swapped",
    (m) => {
      const at = m.staticAccounts.indexOf(THETIS_PROGRAM_ADDRESS);
      expect(at).toBeGreaterThan(0);
      m.staticAccounts[at] = stranger;
    },
  ],
  [
    "the lookup table's address swapped",
    (m) => {
      const lookup = m.addressTableLookups?.[0];
      expect(lookup).toBeDefined();
      if (lookup) lookup.lookupTableAddress = stranger;
    },
  ],
  [
    "the table entry the instruction reads swapped for another index",
    (m) => {
      const lookup = m.addressTableLookups?.[0];
      expect(lookup?.writableIndexes).toStrictEqual([0]);
      if (lookup) lookup.writableIndexes = [1];
    },
  ],
  [
    "the accounts of the Thetis instruction reordered",
    (m) => {
      const thetisInstruction = m.instructions[2];
      expect(thetisInstruction?.accountIndices).toBeDefined();
      thetisInstruction?.accountIndices?.reverse();
    },
  ],
  [
    "the recent blockhash",
    (m) => {
      expect(m.lifetimeToken).toBe("11111111111111111111111111111111");
      m.lifetimeToken = stranger;
    },
  ],
  [
    "the data of the Thetis instruction",
    (m) => {
      const data = m.instructions[2]?.data;
      expect(data?.[0]).toBe(7);
      if (data) data[0] = 8;
    },
  ],
  [
    "the last byte of the data of the Thetis instruction",
    (m) => {
      const data = m.instructions[2]?.data;
      if (data) data[data.length - 1] = 0;
    },
  ],
  [
    "the compute unit limit",
    (m) => {
      const limit = m.instructions[0]?.data;
      expect(limit?.[0]).toBe(2);
      if (limit) limit[1] = (limit[1] ?? 0) ^ 1;
    },
  ],
  [
    "the order of the limit and the price",
    (m) => {
      const [limit, price] = [m.instructions[0], m.instructions[1]];
      if (limit && price) m.instructions.splice(0, 2, price, limit);
    },
  ],
  [
    "an instruction added",
    (m) => {
      m.instructions.push({ programAddressIndex: 2, accountIndices: [0], data: Uint8Array.of(9) });
    },
  ],
  [
    "an instruction removed",
    (m) => {
      m.instructions.pop();
    },
  ],
  [
    "the limit removed",
    (m) => {
      m.instructions.shift();
    },
  ],
  [
    "a second price instruction added",
    (m) => {
      m.instructions.splice(PRICE_AT + 1, 0, {
        programAddressIndex: budgetIndex(m),
        data: priceData(100_000n),
      });
    },
  ],
  [
    "a second price instruction added with the same value as the first",
    (m) => {
      m.instructions.splice(PRICE_AT + 1, 0, {
        programAddressIndex: budgetIndex(m),
        data: priceData(1n),
      });
    },
  ],
];

describe("anything but the price changing", () => {
  it.each(OTHER_CHANGES)("is refused: %s", (_, change) => {
    const changed = altered(ISSUED, change);
    // Not a no-op: the change really altered the message.
    expect(Buffer.from(changed).equals(Buffer.from(ISSUED))).toBe(false);
    expect(differsOnlyInComputePrice(ISSUED, changed)).toBe(false);
  });

  it.each(OTHER_CHANGES)("is refused with a within-cap price rise as well: %s", (_, change) => {
    const changed = altered(withPrice(100_000n), change);
    expect(differsOnlyInComputePrice(ISSUED, changed)).toBe(false);
  });

  it("is refused for a Thetis instruction after an Ed25519 instruction too", () => {
    const text = sharedMessageInstruction(
      [{ wallet, signature: new Uint8Array(64) }],
      new Uint8Array(40),
    );
    const withText = messageBytes(
      issued(commandInstructions(thetis(), text), sponsor, [other]).wire,
    );
    expect(differsOnlyInComputePrice(withText, withPrice(100_000n, withText))).toBe(true);
    const flipped = altered(withText, (m) => {
      const data = m.instructions[3]?.data;
      expect(data?.[0]).toBe(7);
      if (data) data[0] = 8;
    });
    expect(differsOnlyInComputePrice(withText, flipped)).toBe(false);
    expect(differsOnlyInComputePrice(withText, withPrice(100_000n, flipped))).toBe(false);
  });
});

describe("an issued message that has no price instruction", () => {
  // The few widest shapes compile without a price.
  const unpriced = altered(ISSUED, (m) => {
    m.instructions.splice(PRICE_AT, 1);
  });

  it("is never matched, whether the return is the same, has a price inserted or has a limit altered", () => {
    expect(unpriced.length).toBeLessThan(ISSUED.length);
    expect(differsOnlyInComputePrice(unpriced, unpriced)).toBe(false);
    expect(differsOnlyInComputePrice(unpriced, ISSUED)).toBe(false);
    expect(differsOnlyInComputePrice(unpriced, withPrice(100_000n))).toBe(false);
    const limitChanged = altered(unpriced, (m) => {
      const data = m.instructions[0]?.data;
      if (data) data[1] = (data[1] ?? 0) ^ 1;
    });
    expect(differsOnlyInComputePrice(unpriced, limitChanged)).toBe(false);
  });

  it("is not matched when the only compute-budget instruction with a 9-byte body is not a price", () => {
    // Discriminator 2 (a limit) in a 9-byte body is not a price.
    const notPrice = altered(ISSUED, (m) => {
      const price = m.instructions[PRICE_AT];
      if (price) price.data = Uint8Array.of(2, 1, 0, 0, 0, 0, 0, 0, 0);
    });
    expect(differsOnlyInComputePrice(notPrice, withPrice(100_000n, notPrice))).toBe(false);
    expect(differsOnlyInComputePrice(notPrice, notPrice)).toBe(false);
  });
});

describe("bytes that are not the issued message", () => {
  it("is refused for garbage of the same length, empty bytes and short bytes", () => {
    const garbage = new Uint8Array(ISSUED.length);
    for (let index = 0; index < garbage.length; index++) garbage[index] = (index * 37 + 11) & 0xff;
    expect(differsOnlyInComputePrice(ISSUED, garbage)).toBe(false);
    expect(differsOnlyInComputePrice(ISSUED, new Uint8Array(ISSUED.length))).toBe(false);
    expect(differsOnlyInComputePrice(ISSUED, new Uint8Array(0))).toBe(false);
    expect(differsOnlyInComputePrice(ISSUED, ISSUED.slice(0, 20))).toBe(false);
    expect(differsOnlyInComputePrice(ISSUED, ISSUED.slice(0, ISSUED.length - 1))).toBe(false);
  });

  it("is refused when the issued bytes are the garbage", () => {
    const garbage = new Uint8Array(ISSUED.length).fill(0xff);
    expect(differsOnlyInComputePrice(garbage, ISSUED)).toBe(false);
    expect(differsOnlyInComputePrice(garbage, garbage)).toBe(false);
    expect(differsOnlyInComputePrice(new Uint8Array(0), new Uint8Array(0))).toBe(false);
  });

  it("is refused when bytes are appended to the returned message, with or without a price change", () => {
    for (const bytes of [ISSUED, withPrice(100_000n)]) {
      for (const extra of [Uint8Array.of(0), Uint8Array.of(1, 2, 3), new Uint8Array(64)]) {
        const longer = new Uint8Array([...bytes, ...extra]);
        expect(differsOnlyInComputePrice(ISSUED, longer)).toBe(false);
      }
    }
  });

  it("is refused when the same bytes are appended to both, as the appended bytes are not part of the issued message", () => {
    const issuedLonger = new Uint8Array([...ISSUED, 0]);
    const returnedLonger = new Uint8Array([...withPrice(100_000n), 0]);
    expect(differsOnlyInComputePrice(issuedLonger, returnedLonger)).toBe(false);
    expect(differsOnlyInComputePrice(issuedLonger, issuedLonger)).toBe(false);
  });

  it("is refused when the returned message has bytes removed from its end", () => {
    expect(differsOnlyInComputePrice(ISSUED, withPrice(100_000n).slice(0, ISSUED.length - 2))).toBe(
      false,
    );
  });
});
