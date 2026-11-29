// How a failed transaction's error is read (29 Nov: the first full live run on devnet). The RPC
// client returns `{ InstructionError: [index, { Custom: code }] }` with bigint values; the error
// is the program's only when it is at the Thetis instruction, the last of the stored transaction.
// Driven through getCommand on a submitted row whose status read returns the failure. Expected
// codes and details are literals. Every key here is a throwaway.
import { AccountRole, generateKeyPairSigner, type Instruction } from "@solana/kit";
import { THETIS_PROGRAM_ADDRESS } from "@thetis/contracts";
import { describe, expect, it } from "vitest";
import { commandInstructions } from "../src/commands/compile.ts";
import { sharedMessageInstruction } from "../src/commands/ed25519.ts";
import { getCommand } from "../src/commands/lifecycle.ts";
import { COMMAND_ID, commandRow, commandStore, recordingRelay } from "./command-store.ts";
import { computeShape, issued } from "./compute-price.ts";

const sponsorKey = await generateKeyPairSigner();
const sponsor = sponsorKey.address;
const wallet = (await generateKeyPairSigner()).address;
const protocol = (await generateKeyPairSigner()).address;
const other = (await generateKeyPairSigner()).address;

const thetis: Instruction = {
  programAddress: THETIS_PROGRAM_ADDRESS,
  accounts: [
    { address: sponsor, role: AccountRole.WRITABLE_SIGNER },
    { address: protocol, role: AccountRole.READONLY },
    { address: wallet, role: AccountRole.READONLY_SIGNER },
    { address: other, role: AccountRole.WRITABLE },
  ],
  data: new Uint8Array(40),
};

// [limit, price, Thetis]: Thetis is instruction 2.
const plain = issued(commandInstructions(thetis, null), sponsor, [other]).wire;
// [limit, price, Ed25519, Thetis]: Thetis is instruction 3, as for a text kind.
const text = issued(
  commandInstructions(
    thetis,
    sharedMessageInstruction([{ wallet, signature: new Uint8Array(64) }], new Uint8Array(300)),
  ),
  sponsor,
  [other],
).wire;

/** What the relay shows for a submitted command whose transaction failed with `failed`. */
async function errorOf(wire: string, failed: unknown) {
  const store = commandStore(
    commandRow({
      status: "submitted",
      transaction_base64: wire,
      transaction_signature: "1".repeat(64),
      last_valid_block_height: "1000",
      sends: 1,
    }),
    other,
  );
  const { relay } = recordingRelay({
    sponsor: { address: sponsor, privateKey: sponsorKey.keyPair.privateKey },
    status: { slot: 7n, failed, confirmationStatus: "confirmed" },
  });
  const view = await getCommand(relay, store.caller, COMMAND_ID);
  expect(view.status).toBe("failed");
  return view.error;
}

describe("the fixtures", () => {
  it("place Thetis at instruction 2, and at 3 after an Ed25519 instruction, each with the price", () => {
    expect(computeShape(plain).programs).toHaveLength(3);
    expect(computeShape(plain).prices).toHaveLength(1);
    expect(computeShape(text).programs).toHaveLength(4);
    expect(computeShape(text).prices).toHaveLength(1);
  });
});

describe("a failed command's error", () => {
  it("names the program's error when a bigint custom code is at the Thetis instruction", async () => {
    expect(await errorOf(plain, { InstructionError: [2n, { Custom: 6031n }] })).toStrictEqual({
      code: "InsufficientAvailable",
      detail: null,
    });
    expect(await errorOf(text, { InstructionError: [3n, { Custom: 6031n }] })).toStrictEqual({
      code: "InsufficientAvailable",
      detail: null,
    });
  });

  it("reads number values the same way", async () => {
    expect(await errorOf(plain, { InstructionError: [2, { Custom: 6031 }] })).toStrictEqual({
      code: "InsufficientAvailable",
      detail: null,
    });
    expect(await errorOf(text, { InstructionError: [3, { Custom: 6031 }] })).toStrictEqual({
      code: "InsufficientAvailable",
      detail: null,
    });
    expect(await errorOf(text, { InstructionError: [3n, { Custom: 6031 }] })).toStrictEqual({
      code: "InsufficientAvailable",
      detail: null,
    });
  });

  it("names a code below 6000 as an Anchor error: custom 0 is Anchor0", async () => {
    expect(await errorOf(text, { InstructionError: [3n, { Custom: 0n }] })).toStrictEqual({
      code: "Anchor0",
      detail: null,
    });
    expect(await errorOf(plain, { InstructionError: [2, { Custom: 0 }] })).toStrictEqual({
      code: "Anchor0",
      detail: null,
    });
    expect(await errorOf(plain, { InstructionError: [2n, { Custom: 3012n }] })).toStrictEqual({
      code: "Anchor3012",
      detail: null,
    });
  });

  it("keeps a code that is not one of the program's as Custom<code>", async () => {
    expect(await errorOf(plain, { InstructionError: [2n, { Custom: 9999n }] })).toStrictEqual({
      code: "Custom9999",
      detail: null,
    });
  });

  it("is TransactionError with the JSON error when it is at another instruction, bigints written as strings", async () => {
    // The compute-budget instructions are 0 and 1; an error there is not the program's.
    expect(await errorOf(plain, { InstructionError: [0n, { Custom: 6031n }] })).toStrictEqual({
      code: "TransactionError",
      detail: '{"InstructionError":["0",{"Custom":"6031"}]}',
    });
    expect(await errorOf(plain, { InstructionError: [1, { Custom: 6031 }] })).toStrictEqual({
      code: "TransactionError",
      detail: '{"InstructionError":[1,{"Custom":6031}]}',
    });
    // An index past the last instruction, and one a text kind's Ed25519 instruction would take.
    expect(await errorOf(plain, { InstructionError: [3n, { Custom: 6031n }] })).toStrictEqual({
      code: "TransactionError",
      detail: '{"InstructionError":["3",{"Custom":"6031"}]}',
    });
    expect(await errorOf(text, { InstructionError: [2n, { Custom: 6031n }] })).toStrictEqual({
      code: "TransactionError",
      detail: '{"InstructionError":["2",{"Custom":"6031"}]}',
    });
  });

  it("is TransactionError with the JSON error when the inner error is not a custom code", async () => {
    expect(await errorOf(plain, { InstructionError: [2n, "InvalidAccountData"] })).toStrictEqual({
      code: "TransactionError",
      detail: '{"InstructionError":["2","InvalidAccountData"]}',
    });
    expect(await errorOf(text, { InstructionError: [3n, { BorshIoError: "bad" }] })).toStrictEqual({
      code: "TransactionError",
      detail: '{"InstructionError":["3",{"BorshIoError":"bad"}]}',
    });
    expect(await errorOf(plain, { InstructionError: [2n, { Custom: "6031" }] })).toStrictEqual({
      code: "TransactionError",
      detail: '{"InstructionError":["2",{"Custom":"6031"}]}',
    });
    expect(await errorOf(plain, { InstructionError: [2n, null] })).toStrictEqual({
      code: "TransactionError",
      detail: '{"InstructionError":["2",null]}',
    });
  });

  it("is TransactionError for a failure that is not an instruction error, and a malformed one, without throwing", async () => {
    expect(await errorOf(plain, "BlockhashNotFound")).toStrictEqual({
      code: "TransactionError",
      detail: '"BlockhashNotFound"',
    });
    expect(await errorOf(plain, { InsufficientFundsForRent: { account_index: 4n } })).toStrictEqual(
      {
        code: "TransactionError",
        detail: '{"InsufficientFundsForRent":{"account_index":"4"}}',
      },
    );
    expect(await errorOf(plain, { InstructionError: [] })).toStrictEqual({
      code: "TransactionError",
      detail: '{"InstructionError":[]}',
    });
    expect(await errorOf(plain, { InstructionError: "oops" })).toStrictEqual({
      code: "TransactionError",
      detail: '{"InstructionError":"oops"}',
    });
  });

  it("is TransactionError when the stored transaction cannot say where Thetis is", async () => {
    expect(await errorOf("AAAA", { InstructionError: [2n, { Custom: 6031n }] })).toStrictEqual({
      code: "TransactionError",
      detail: '{"InstructionError":["2",{"Custom":"6031"}]}',
    });
  });
});
