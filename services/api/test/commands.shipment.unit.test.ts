// Shipping from the web (program-custody.md §12): the two relay kinds, the Prepare shipment text
// and the manifest helpers against §6.2 and §6.3's known answers, and each transaction's size.
import { createHash } from "node:crypto";
import {
  type Address,
  createNoopSigner,
  generateKeyPairSigner,
  getAddressDecoder,
} from "@solana/kit";
import { getRegisterBatchInstruction, THETIS_PROGRAM_ADDRESS } from "@thetis/contracts";
import { describe, expect, it } from "vitest";
import {
  admittedKeys,
  commandInstructions,
  MAX_TRANSACTION_BYTES,
  measureCommand,
  tableCandidates,
} from "../src/commands/compile.ts";
import { sharedMessageInstruction } from "../src/commands/ed25519.ts";
import {
  buildInstruction,
  createdTableAddresses,
  KIND_SPECS,
  validateArgs,
} from "../src/commands/plan.ts";
import {
  batchLeaf,
  loadDigest,
  manifestDigest,
  manifestRecord,
  manifestTree,
  prepareShipmentMessage,
} from "../src/commands/texts.ts";
import { computeShape, issued } from "./compute-price.ts";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const filled = (fill: number) => new Uint8Array(32).fill(fill);
const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const newKey = async () => (await generateKeyPairSigner()).address;
const INSTANCE = Uint8Array.from(Buffer.from("00112233445566778899aabbccddeeff", "hex"));
const VALID_UNTIL = 1_795_098_725n;
const LOT_KG = 5_000_000n;

describe("manifest tree (program-custody.md §6.3 known answers)", () => {
  it("M1: one 5,000 t batch; its leaf, root and proof", () => {
    const leaf = batchLeaf(0, LOT_KG, filled(0x11), filled(0x33), filled(0x44));
    expect(hex(leaf)).toBe("c462e25edead2a478f7534f928d94a2dd85acedcead8d997c031e715f4bcb8d1");
    const { root, proofs } = manifestTree([leaf]);
    expect(hex(root)).toBe("8df721d308bd44a37494f5362fff9cb0ac090efc83e7f2cb152177dc7b602486");
    expect(proofs[0]?.map(hex)).toStrictEqual([
      "00".repeat(32),
      "ae0798d0ecaed2b778eddebf18f071a561c53658c05e76cedecc27cafbdbc577",
      "90534fe0aff6db9edb29eee74e78a386916a581c8e6465349493e1a6c87241e1",
      "bea16162721bca4b6e1782cbdc695a471522157c6716f508db47c599195340f4",
    ]);
  });

  it("M2: 3,000 t and 2,000 t; each proof starts with the other leaf", () => {
    const first = batchLeaf(0, 3_000_000n, filled(0x11), filled(0x33), filled(0x44));
    const second = batchLeaf(1, 2_000_000n, filled(0x11), filled(0x55), filled(0x66));
    const { root, proofs } = manifestTree([first, second]);
    expect(hex(root)).toBe("4c71a1be02e39b85eacad7da6a0dc84ed7607b211f5e6c66276a5d79080c99cd");
    expect(hex(proofs[0]?.[0] as Uint8Array)).toBe(hex(second));
    expect(hex(proofs[1]?.[0] as Uint8Array)).toBe(hex(first));
    expect(proofs[0]?.slice(1).map(hex)).toStrictEqual(proofs[1]?.slice(1).map(hex));
  });

  it("refuses no leaves and more than sixteen", () => {
    expect(() => manifestTree([])).toThrow();
    expect(() => manifestTree(Array.from({ length: 17 }, () => filled(1)))).toThrow();
  });
});

describe("Prepare shipment text (program-custody.md §6.2 vector)", () => {
  it("is 558 bytes with the vector's SHA-256", () => {
    const leaf = batchLeaf(0, LOT_KG, filled(0x11), filled(0x33), filled(0x44));
    const text = prepareShipmentMessage(
      THETIS_PROGRAM_ADDRESS,
      INSTANCE,
      "CR-0001",
      new Uint8Array(16).fill(0x22),
      LOT_KG,
      "Khunou Ore Exports",
      "Port Terminal T1",
      "PORT-T1",
      1,
      manifestTree([leaf]).root,
      { sha256: filled(0xdd), version: 1 },
      0n,
      VALID_UNTIL,
    );
    expect(text.length).toBe(558);
    expect(sha(text)).toBe("86e56551651bc2e465735800ce765ef264b9ec7dc532f26623e19ecd48cf1d53");
    const lines = new TextDecoder().decode(text).split("\n");
    expect(lines).toContain(
      "Manifest: 8df721d308bd44a37494f5362fff9cb0ac090efc83e7f2cb152177dc7b602486",
    );
    expect(lines).toContain(`Departure document: ${"dd".repeat(32)} v1`);
  });
});

describe("load identity and manifest record (§3, §12)", () => {
  it("hashes the normalised vehicle and note under thetis-load-v1", () => {
    expect(hex(loadDigest("ABC123GP", "CN-0001"))).toBe(sha("thetis-load-v1\nABC123GP\nCN-0001"));
  });

  it("the manifest record names the lot, shipment, batch, quantity, carrier and load", () => {
    const record = manifestRecord({
      lotId: "CR-0001",
      shipmentId: new Uint8Array(16).fill(0x22),
      index: 0,
      batchCount: 1,
      quantityKg: LOT_KG,
      carrier: "Carrier1111111111111111111111111111111111" as string,
      loadDigest: filled(0x33),
    });
    expect(record).toBe(
      [
        "thetis-manifest-v1",
        "CR-0001",
        "22".repeat(16),
        "1 of 1",
        "5000000",
        "Carrier1111111111111111111111111111111111",
        "33".repeat(32),
      ].join("\n"),
    );
    expect(hex(manifestDigest(record))).toBe(sha(record));
  });
});

describe("the shipping kind specs and args", () => {
  it("attest_departure: one custodian transaction signer with ATTEST_TRANSPORT", () => {
    const spec = KIND_SPECS.attest_departure;
    expect(spec.args).toStrictEqual(["lot", "evidenceVersionId", "validForDays"]);
    expect(spec.signers).toStrictEqual([
      {
        role: "custodian",
        method: "transaction",
        scope: "ATTEST_TRANSPORT",
        preCheckAuthority: true,
      },
    ]);
    expect(spec.event).toBe("DocumentAttested");
  });

  it("prepare_shipment: the owner's text with SHIP, in the custody window", () => {
    const spec = KIND_SPECS.prepare_shipment;
    expect(spec.args).toStrictEqual([
      "lot",
      "destinationClass",
      "carrier",
      "vehicleId",
      "consignmentNote",
    ]);
    expect(spec.signers).toStrictEqual([
      { role: "owner", method: "text", scope: "SHIP", preCheckAuthority: true },
    ]);
    expect(spec.event).toBe("ShipmentPrepared");
    expect(spec.textWindowSecs).toBe(570n);
  });

  it("validates each argument", async () => {
    const lot = await newKey();
    const destinationClass = await newKey();
    const good = {
      lot,
      destinationClass,
      carrier: "0d6c6f2e-3b1c-4f9a-9f71-5a3a6c1b2d10",
      vehicleId: "abc 123 gp",
      consignmentNote: "CN-0001",
    };
    expect(validateArgs("prepare_shipment", good)).toStrictEqual(good);
    for (const [key, value] of [
      ["vehicleId", "   "],
      ["vehicleId", "x".repeat(65)],
      ["consignmentNote", "line\nbreak"],
      ["carrier", "mosela"],
      ["destinationClass", "not-an-address"],
    ] as const) {
      expect(() => validateArgs("prepare_shipment", { ...good, [key]: value }), key).toThrow();
    }
    expect(() => validateArgs("prepare_shipment", { ...good, extra: "1" })).toThrow();
    const attest = {
      lot,
      evidenceVersionId: "0d6c6f2e-3b1c-4f9a-9f71-5a3a6c1b2d10",
      validForDays: "30",
    };
    expect(validateArgs("attest_departure", attest)).toStrictEqual(attest);
    expect(() => validateArgs("attest_departure", { ...attest, validForDays: "0" })).toThrow();
    expect(() => validateArgs("attest_departure", { ...attest, validForDays: "366" })).toThrow();
  });
});

async function keys(names: readonly string[]) {
  const plan: Record<string, string> = {};
  for (const name of names) plan[name] = await newKey();
  return plan;
}

describe("transaction sizes (devnet's 1,232 bytes)", () => {
  async function prepared(text: (owner: Address) => Uint8Array) {
    const plan = await keys([
      "ownerOrg",
      "lot",
      "position",
      "sourceClass",
      "destinationClass",
      "destinationOrg",
      "departureDocument",
      "departureIssuer",
      "shipment",
    ]);
    Object.assign(plan, {
      shipmentId: "22".repeat(16),
      batchCount: "1",
      manifestRoot: "44".repeat(32),
      expectedRevision: "18446744073709551615",
      validUntil: String(VALID_UNTIL),
    });
    const sponsor = await newKey();
    const protocol = await newKey();
    const owner = await newKey();
    const thetis = await buildInstruction({
      kind: "prepare_shipment",
      plan,
      protocol,
      sponsor,
      wallets: { owner },
    });
    const ed25519 = sharedMessageInstruction(
      [{ wallet: owner, signature: new Uint8Array(64) }],
      text(owner),
    );
    const instructions = commandInstructions(thetis, ed25519);
    const candidates = tableCandidates(thetis, { protocol, sponsor, signers: [owner] });
    // Every account exists but the Shipment, which the relay appends to the table first (§4.6).
    const admitted = admittedKeys(
      candidates,
      candidates.map((key) => key !== plan.shipment),
      new Set(),
      createdTableAddresses("prepare_shipment", plan),
    );
    return { plan, thetis, sponsor, protocol, instructions, admitted };
  }

  it("prepare_shipment: 14 accounts, the Shipment in the table, and the demo text fits with the price", async () => {
    const { plan, thetis, sponsor, protocol, instructions, admitted } = await prepared(() =>
      prepareShipmentMessage(
        THETIS_PROGRAM_ADDRESS,
        INSTANCE,
        "CR-0001",
        new Uint8Array(16).fill(0x22),
        LOT_KG,
        "Khunou Ore Exports",
        "Port Terminal T1",
        "PORT-T1",
        1,
        filled(0x44),
        { sha256: filled(0xdd), version: 1 },
        0n,
        VALID_UNTIL,
      ),
    );
    expect(thetis.accounts?.length).toBe(14);
    expect(thetis.accounts?.[0]?.address).toBe(sponsor);
    expect(thetis.accounts?.[1]?.address).toBe(protocol);
    expect(thetis.accounts?.[11]?.address).toBe(plan.shipment);
    expect(admitted).toContain(plan.shipment);
    expect(measureCommand(instructions, sponsor, admitted)).toBeLessThanOrEqual(
      MAX_TRANSACTION_BYTES,
    );
    expect(computeShape(issued(instructions, sponsor, admitted).wire).prices).toHaveLength(1);
  });

  it("prepare_shipment: the widest text (16-character ids, 48-character names, state.rs MAX_DISPLAY_NAME) still fits", async () => {
    const { sponsor, instructions, admitted } = await prepared(() =>
      prepareShipmentMessage(
        THETIS_PROGRAM_ADDRESS,
        INSTANCE,
        "X".repeat(16),
        new Uint8Array(16).fill(0x22),
        18_446_744_073_709_551_615n,
        "O".repeat(48),
        "D".repeat(48),
        "S".repeat(16),
        1,
        filled(0x44),
        { sha256: filled(0xdd), version: 4_294_967_295 },
        18_446_744_073_709_551_615n,
        VALID_UNTIL,
      ),
    );
    expect(measureCommand(instructions, sponsor, admitted)).toBeLessThanOrEqual(
      MAX_TRANSACTION_BYTES,
    );
  });

  it("attest_departure fits with the document static and the custodian's wallet signing", async () => {
    const plan = await keys(["custodianOrg", "lot", "document"]);
    Object.assign(plan, {
      version: "1",
      sha256: "dd".repeat(32),
      validUntil: String(VALID_UNTIL),
    });
    const sponsor = await newKey();
    const protocol = await newKey();
    const custodian = await newKey();
    const thetis = await buildInstruction({
      kind: "attest_departure",
      plan,
      protocol,
      sponsor,
      wallets: { custodian },
    });
    expect(thetis.accounts?.map((meta) => meta.address)).toStrictEqual([
      protocol,
      plan.custodianOrg,
      expect.any(String),
      plan.document,
      custodian,
      sponsor,
      "11111111111111111111111111111111",
    ]);
    const instructions = commandInstructions(thetis, null);
    const candidates = tableCandidates(thetis, { protocol, sponsor, signers: [custodian] });
    const admitted = admittedKeys(
      candidates,
      candidates.map((key) => key !== plan.document),
      new Set(),
    );
    expect(measureCommand(instructions, sponsor, admitted)).toBeLessThanOrEqual(
      MAX_TRANSACTION_BYTES,
    );
  });

  it("register_batch fits with no lookup table at all", async () => {
    const sponsor = await newKey();
    const register = getRegisterBatchInstruction({
      payer: createNoopSigner(sponsor),
      protocol: await newKey(),
      shipment: await newKey(),
      batch: getAddressDecoder().decode(filled(9)) as Address,
      index: 0,
      quantityKg: LOT_KG,
      carrier: await newKey(),
      loadDigest: filled(0x33),
      manifestDigest: filled(0x44),
      proof: [filled(1), filled(2), filled(3), filled(4)],
    });
    const instructions = commandInstructions(register, null);
    const bytes = measureCommand(instructions, sponsor, []);
    expect(bytes).toBeLessThanOrEqual(MAX_TRANSACTION_BYTES);
    expect(computeShape(issued(instructions, sponsor, []).wire).prices).toHaveLength(1);
  });
});
