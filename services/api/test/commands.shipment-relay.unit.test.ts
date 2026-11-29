// Shipping on the relay against fakes (program-custody.md §12): the batch registration after a
// confirmed prepare_shipment, and prepare_shipment's and attest_departure's refusals before any
// text exists. Every key is a throwaway; nothing here reaches a network or a database.
import { randomUUID } from "node:crypto";
import {
  type Address,
  generateKeyPairSigner,
  getAddressDecoder,
  getAddressEncoder,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionDecoder,
  type KeyPairSigner,
  type MaybeEncodedAccount,
  partiallySignTransaction,
} from "@solana/kit";
import {
  BatchStage,
  DocumentKind,
  findOrganisationPda,
  findPositionPda,
  getCustodianClassEncoder,
  getDocumentAttestationEncoder,
  getLotEncoder,
  getManifestBatchEncoder,
  getOrganisationEncoder,
  getPositionEncoder,
  getShipmentEncoder,
  LotState,
  Restriction,
  Role,
  ShipmentStatus,
  THETIS_PROGRAM_ADDRESS,
} from "@thetis/contracts";
import { beforeEach, describe, expect, it } from "vitest";
import { type ChainPort, ChainUnavailableError } from "../src/commands/chain.ts";
import { type Caller, type Relay, registerBatch } from "../src/commands/lifecycle.ts";
import {
  type Organisationish,
  type PrepareContext,
  prepare,
  Reader,
} from "../src/commands/plan.ts";
import type { CommandRow } from "../src/commands/views.ts";

const filled = (fill: number) => new Uint8Array(32).fill(fill);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const key = async () => (await generateKeyPairSigner()).address;
const TABLE = "AddressLookupTab1e1111111111111111111111111" as Address;
const LOT_KG = 5_000_000n;

function account(address: Address, data: ArrayLike<number>): MaybeEncodedAccount {
  return {
    exists: true,
    address,
    data: Uint8Array.from(data),
    executable: false,
    lamports: 1_000_000n as never,
    programAddress: THETIS_PROGRAM_ADDRESS,
    space: BigInt(data.length),
  } as MaybeEncodedAccount;
}

type Status = Awaited<ReturnType<ChainPort["status"]>>;

/** A chain whose accounts, statuses and block height the test sets; `send` records each wire. */
function fakeChain() {
  const accounts = new Map<string, MaybeEncodedAccount>();
  const statuses = new Map<string, Status>();
  const sent: string[] = [];
  const state = { height: 10n, sendFails: false, onSend: (_wire: string) => {} };
  const chain = {
    accounts: async (addresses: Address[]) =>
      addresses.map(
        (address) => accounts.get(address) ?? ({ exists: false, address } as MaybeEncodedAccount),
      ),
    programAccounts: async () => [...accounts.values()].filter((a) => a.exists) as never,
    status: async (signature: string) => statuses.get(signature) ?? null,
    blockHeight: async () => state.height,
    latestBlockhash: async () => ({
      blockhash: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY",
      lastValidBlockHeight: state.height + 150n,
    }),
    send: async (wire: string) => {
      if (state.sendFails) throw new ChainUnavailableError(new Error("ECONNRESET"));
      sent.push(wire);
      state.onSend(wire);
    },
    chainTime: async () => 1_800_000_000n,
  } as unknown as ChainPort;
  return { chain, accounts, statuses, sent, state };
}

async function world() {
  const sponsorKey: KeyPairSigner = await generateKeyPairSigner();
  const fake = fakeChain();
  const relay: Relay = {
    network: "devnet",
    programId: THETIS_PROGRAM_ADDRESS,
    protocol: await key(),
    chain: fake.chain,
    sponsor: {
      address: async () => sponsorKey.address,
      sign: async (wire: string) => {
        const transaction = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
        const signed = await partiallySignTransaction([sponsorKey.keyPair], transaction);
        return getBase64EncodedWireTransaction(signed);
      },
    } as never,
    sleep: async () => {},
    now: () => Date.now(),
  };
  const plan: Record<string, string> = {
    batch: await key(),
    shipment: await key(),
    lot: await key(),
    sourceCustodian: await key(),
    carrier: await key(),
    batchCount: "1",
    batchIndex: "0",
    batchQuantityKg: String(LOT_KG),
    loadDigest: hex(filled(0x33)),
    manifestDigest: hex(filled(0x44)),
    proof: [1, 2, 3, 4].map((fill) => hex(filled(fill))).join(","),
  };
  const ref = {
    row: {
      id: randomUUID(),
      kind: "prepare_shipment",
      status: "confirmed",
      revision: 3,
      plan,
      outcome: { event: "ShipmentPrepared", slot: "9", data: {} },
      error_code: null,
      error_detail: null,
      transaction_base64: null,
      network: "devnet",
      program_id: THETIS_PROGRAM_ADDRESS,
      protocol: relay.protocol,
    } as unknown as CommandRow,
  };
  const writes: Partial<CommandRow>[] = [];
  const service = {
    from(table: string) {
      let patch: Partial<CommandRow> | null = null;
      const query = {
        update(next: Partial<CommandRow>) {
          patch = next;
          return query;
        },
        select: () => query,
        eq: () => query,
        single: () => query,
        // biome-ignore lint/suspicious/noThenProperty: the fake stands in for a query builder.
        then(resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) {
          let result: unknown;
          if (table === "relay_lookup_tables") result = { data: { address: TABLE }, error: null };
          else if (patch) {
            writes.push(patch);
            ref.row = { ...ref.row, ...patch } as CommandRow;
            result = { data: [ref.row], error: null };
          } else result = { data: ref.row, error: null };
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return query;
    },
  };
  const context = { userId: "u", caller: service, service } as unknown as Caller;
  const putShipment = (status: ShipmentStatus = ShipmentStatus.Prepared) =>
    fake.accounts.set(
      plan.shipment as string,
      account(
        plan.shipment as Address,
        getShipmentEncoder().encode({
          protocol: relay.protocol,
          shipmentId: new Uint8Array(16).fill(0x22),
          lot: plan.lot as Address,
          position: filledKey(5),
          owner: filledKey(6),
          source: filledKey(7),
          sourceCustodian: plan.sourceCustodian as Address,
          destination: filledKey(8),
          destinationCustodian: filledKey(9),
          committedKg: LOT_KG,
          lockedKg: LOT_KG,
          batchCount: 1,
          manifestRoot: filled(0x10),
          departureDocument: filledKey(11),
          registeredCount: 0,
          registeredKg: 0n,
          departedCount: 0,
          departedKg: 0n,
          arrivedCount: 0,
          arrivedKg: 0n,
          status,
          preparedAt: 1n,
          revision: 0n,
          bump: 255,
        }),
      ),
    );
  const putBatch = (override: { carrier?: Address; holder?: Address; sequence?: bigint } = {}) =>
    fake.accounts.set(
      plan.batch as string,
      account(
        plan.batch as Address,
        getManifestBatchEncoder().encode({
          protocol: relay.protocol,
          shipment: plan.shipment as Address,
          lot: plan.lot as Address,
          index: 0,
          batchCount: 1,
          quantityKg: LOT_KG,
          carrier: override.carrier ?? (plan.carrier as Address),
          loadDigest: filled(0x33),
          manifestDigest: filled(0x44),
          holder: override.holder ?? (plan.sourceCustodian as Address),
          stage: BatchStage.AtSource,
          sequence: override.sequence ?? 0n,
          observationCount: 0,
          departedAt: null,
          arrivedAt: null,
          bump: 254,
        }),
      ),
    );
  return {
    relay,
    context,
    fake,
    writes,
    ref,
    plan,
    putShipment,
    putBatch,
    sponsor: sponsorKey.address,
  };
}

function filledKey(fill: number): Address {
  return getAddressDecoder().decode(filled(fill));
}

describe("registerBatch after a confirmed prepare_shipment (§12)", () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeEach(async () => {
    w = await world();
  });

  it("a batch already present with the plan's leaf is registered: nothing is sent or written", async () => {
    w.putShipment();
    w.putBatch();
    await registerBatch(w.relay, w.context, w.ref.row);
    expect(w.fake.sent).toHaveLength(0);
    expect(w.writes).toHaveLength(0);
  });

  it("a moved holder after a handover still matches (the holder is checked only at sequence 0)", async () => {
    w.putShipment();
    w.putBatch({ holder: await key(), sequence: 1n });
    await registerBatch(w.relay, w.context, w.ref.row);
    expect(w.writes).toHaveLength(0);
  });

  it("a batch present with other values is BATCH_CONFLICT, and nothing is sent", async () => {
    w.putShipment();
    w.putBatch({ carrier: await key() });
    const row = await registerBatch(w.relay, w.context, w.ref.row);
    expect(row.error_code).toBe("BATCH_CONFLICT");
    expect(w.fake.sent).toHaveLength(0);
    // Ended: a later read neither sends nor writes again.
    await registerBatch(w.relay, w.context, row);
    expect(w.writes).toHaveLength(1);
  });

  it("an absent batch is sent once; two concurrent reads share that one send", async () => {
    w.putShipment();
    const [first, second] = await Promise.all([
      registerBatch(w.relay, w.context, w.ref.row),
      registerBatch(w.relay, w.context, w.ref.row),
    ]);
    expect(w.fake.sent).toHaveLength(1);
    expect(first.error_code).toBeNull();
    expect(second.error_code).toBeNull();
    // A later read while the attempt can still land sends nothing new.
    await registerBatch(w.relay, w.context, w.ref.row);
    expect(w.fake.sent).toHaveLength(1);
  });

  it("a failed attempt whose batch is now present and matching is registered, never a failure", async () => {
    w.putShipment();
    await registerBatch(w.relay, w.context, w.ref.row);
    const [wire] = w.fake.sent as [string];
    w.fake.statuses.set(signatureOf58(wire, w.sponsor), {
      slot: 1n,
      failed: { InstructionError: [1, { Custom: 0 }] },
      confirmationStatus: "confirmed",
    });
    w.putBatch();
    const row = await registerBatch(w.relay, w.context, w.ref.row);
    expect(row.error_code).toBeNull();
    expect(w.writes).toHaveLength(0);
  });

  it("a failed attempt with the batch still absent is BATCH_REGISTRATION_FAILED, never retried", async () => {
    w.putShipment();
    await registerBatch(w.relay, w.context, w.ref.row);
    const [wire] = w.fake.sent as [string];
    w.fake.statuses.set(signatureOf58(wire, w.sponsor), {
      slot: 1n,
      failed: { InstructionError: [1, { Custom: 6000 }] },
      confirmationStatus: "confirmed",
    });
    const row = await registerBatch(w.relay, w.context, w.ref.row);
    expect(row.error_code).toBe("BATCH_REGISTRATION_FAILED");
    expect(row.error_detail).toMatch(/^batch 1: /);
    await registerBatch(w.relay, w.context, row);
    expect(w.fake.sent).toHaveLength(1);
  });

  it("an attempt past its blockhash with the batch absent is resent once, with the same leaf", async () => {
    w.putShipment();
    await registerBatch(w.relay, w.context, w.ref.row);
    w.fake.state.height += 1_000n;
    await registerBatch(w.relay, w.context, w.ref.row);
    expect(w.fake.sent).toHaveLength(2);
    const data = (wire: string) => {
      const message = getTransactionDecoder().decode(getBase64Encoder().encode(wire)).messageBytes;
      return hex(Uint8Array.from(message).slice(-241));
    };
    expect(data(w.fake.sent[1] as string)).toBe(data(w.fake.sent[0] as string));
    await registerBatch(w.relay, w.context, w.ref.row);
    expect(w.fake.sent).toHaveLength(2);
  });

  it("a send that throws leaves no attempt behind: the next read sends again", async () => {
    w.putShipment();
    w.fake.state.sendFails = true;
    const deferred = await registerBatch(w.relay, w.context, w.ref.row);
    expect(deferred.error_code).toBeNull();
    expect(w.fake.sent).toHaveLength(0);
    w.fake.state.sendFails = false;
    await registerBatch(w.relay, w.context, w.ref.row);
    expect(w.fake.sent).toHaveLength(1);
  });

  it("an absent or cancelled shipment sends nothing", async () => {
    await registerBatch(w.relay, w.context, w.ref.row);
    expect(w.fake.sent).toHaveLength(0);
    w.putShipment(ShipmentStatus.Cancelled);
    await registerBatch(w.relay, w.context, w.ref.row);
    expect(w.fake.sent).toHaveLength(0);
    expect(w.writes).toHaveLength(0);
  });
});

/** The base58 transaction id of a wire, as the relay stores it. */
function signatureOf58(wire: string, sponsor: Address): string {
  const transaction = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
  return getBase58Decoder().decode(transaction.signatures[sponsor] as Uint8Array);
}

// ---------------------------------------------------------------- the preparers' refusals

const UUIDS = {
  owner: "11111111-1111-4111-8111-111111111111",
  source: "22222222-2222-4222-8222-222222222222",
  port: "33333333-3333-4333-8333-333333333333",
  carrier: "44444444-4444-4444-8444-444444444444",
  terminalCarrier: "55555555-5555-4555-8555-555555555555",
};

async function custodyWorld(
  options: {
    lotState?: LotState;
    occupiedKg?: bigint;
    documents?: { version: number; validUntil: bigint; revoked?: boolean }[];
    batchExists?: boolean;
  } = {},
) {
  const fake = fakeChain();
  const protocol = await key();
  const lot = await key();
  const classPolicy = await key();
  const sourceClass = await key();
  const portClass = await key();
  const orgs: Record<keyof typeof UUIDS, Address> = {} as never;
  const roles: Record<keyof typeof UUIDS, Role> = {
    owner: Role.Exporter,
    source: Role.Custodian,
    port: Role.Terminal,
    carrier: Role.Transporter,
    terminalCarrier: Role.Terminal,
  };
  for (const [name, uuid] of Object.entries(UUIDS) as [keyof typeof UUIDS, string][]) {
    const orgId = Uint8Array.from(Buffer.from(uuid.replaceAll("-", ""), "hex"));
    const [address] = await findOrganisationPda({ protocol, orgId });
    orgs[name] = address;
    fake.accounts.set(
      address,
      account(
        address,
        getOrganisationEncoder().encode({
          protocol,
          orgId,
          role: roles[name],
          displayName: name,
          admin: protocol,
          related: [],
          bump: 1,
        }),
      ),
    );
  }
  fake.accounts.set(
    lot,
    account(
      lot,
      getLotEncoder().encode({
        protocol,
        lotId: "CR-0001",
        classPolicy,
        classVersion: 1,
        grade: "LG6",
        custodianClass: sourceClass,
        intake: protocol,
        parent: null,
        root: lot,
        mint: protocol,
        supplyKg: LOT_KG,
        state: options.lotState ?? LotState.Stored,
        restriction: Restriction.Normal,
        expiresAt: 0n,
        revision: 4n,
        liveChildren: 0,
        bump: 1,
      }),
    ),
  );
  const [position] = await findPositionPda({ lot, owner: orgs.owner });
  fake.accounts.set(
    position,
    account(
      position,
      getPositionEncoder().encode({
        protocol,
        lot,
        owner: orgs.owner,
        quantityKg: LOT_KG,
        lockedKg: LOT_KG,
        reservedKg: 0n,
        revision: 2n,
        bump: 1,
      }),
    ),
  );
  const site = (custodian: Address, siteCode: string, occupiedKg: bigint) =>
    getCustodianClassEncoder().encode({
      protocol,
      custodian,
      classPolicy,
      siteCode,
      approvedCapacityKg: 5_000_000n,
      occupiedKg,
      reservedInboundKg: 0n,
      bump: 1,
    });
  fake.accounts.set(sourceClass, account(sourceClass, site(orgs.source, "KOPANO-YARD-1", LOT_KG)));
  fake.accounts.set(
    portClass,
    account(portClass, site(orgs.port, "PORT-T1", options.occupiedKg ?? 0n)),
  );
  for (const [index, document] of (options.documents ?? []).entries()) {
    const address = await key();
    fake.accounts.set(
      address,
      account(
        address,
        getDocumentAttestationEncoder().encode({
          protocol,
          kind: DocumentKind.Departure,
          subject: new Uint8Array(getAddressEncoder().encode(lot)),
          version: document.version,
          issuer: orgs.source,
          sha256: filled(0xd0 + index),
          validUntil: document.validUntil,
          revokedAt: document.revoked ? 5n : null,
          bump: 1,
        }),
      ),
    );
  }
  if (options.batchExists) {
    const { findBatchPda } = await import("@thetis/contracts");
    const { loadDigest } = await import("../src/commands/texts.ts");
    const [batch] = await findBatchPda({ protocol, loadDigest: loadDigest("ABC123GP", "CN-0001") });
    fake.accounts.set(batch, account(batch, filled(1)));
  }
  const context = (
    initiator: keyof typeof UUIDS,
    args: Record<string, string>,
  ): PrepareContext => ({
    reader: new Reader(fake.chain, protocol),
    programId: THETIS_PROGRAM_ADDRESS,
    protocol,
    instanceId: new Uint8Array(16),
    settlementMode: 0,
    chainTime: 1_800_000_000n,
    initiator: {
      address: orgs[initiator],
      uuid: UUIDS[initiator],
      name: initiator,
      role: roles[initiator],
    } satisfies Organisationish,
    args,
    evidenceDigest: async () => "ab".repeat(32),
    callerLinks: async () => [],
  });
  const ship = (overrides: Record<string, string> = {}) =>
    prepare(
      "prepare_shipment",
      context("owner", {
        lot,
        destinationClass: portClass,
        carrier: UUIDS.carrier,
        vehicleId: "abc 123 gp",
        consignmentNote: "cn-0001",
        ...overrides,
      }),
    );
  return { ship, context, lot, portClass, sourceClass };
}

const NOW = 1_800_000_000n;
const VALID = [{ version: 1, validUntil: NOW + 86_400n }];

describe("prepare_shipment refusals before a text exists", () => {
  it("prepares with the highest valid departure document, skipping revoked and expired ones", async () => {
    const w = await custodyWorld({
      documents: [
        { version: 1, validUntil: NOW + 86_400n },
        { version: 2, validUntil: NOW - 1n },
        { version: 3, validUntil: NOW + 86_400n, revoked: true },
      ],
    });
    const prepared = await w.ship();
    const line = prepared.fields.find(({ label }) => label === "Departure document")?.value;
    expect(line).toBe(`${hex(filled(0xd0))} v1`);
    expect(prepared.plan.sourceCustodian).toBeDefined();
  });

  it("no valid departure document is DEPARTURE_DOCUMENT_MISSING", async () => {
    const w = await custodyWorld({ documents: [{ version: 1, validUntil: NOW, revoked: false }] });
    await expect(w.ship()).rejects.toMatchObject({ code: "DEPARTURE_DOCUMENT_MISSING" });
  });

  it("a registered load identity is BATCH_EXISTS", async () => {
    const w = await custodyWorld({ documents: VALID, batchExists: true });
    await expect(w.ship()).rejects.toMatchObject({ code: "BATCH_EXISTS" });
  });

  it("a destination without room for the lot is OVER_CAPACITY", async () => {
    const w = await custodyWorld({ documents: VALID, occupiedKg: 1n });
    await expect(w.ship()).rejects.toMatchObject({ code: "OVER_CAPACITY" });
  });

  it("a lot that is not Stored is LOT_NOT_STORED", async () => {
    const w = await custodyWorld({ documents: VALID, lotState: LotState.Prepared });
    await expect(w.ship()).rejects.toMatchObject({ code: "LOT_NOT_STORED" });
  });

  it("a carrier that is not a Transporter, or the lot's own site, is VALIDATION", async () => {
    const w = await custodyWorld({ documents: VALID });
    await expect(w.ship({ carrier: UUIDS.terminalCarrier })).rejects.toMatchObject({
      code: "VALIDATION",
    });
    await expect(w.ship({ destinationClass: w.sourceClass })).rejects.toMatchObject({
      code: "VALIDATION",
    });
  });
});

describe("attest_departure", () => {
  it("attests at the highest existing version plus one, revoked and expired included", async () => {
    const w = await custodyWorld({
      documents: [
        { version: 1, validUntil: NOW + 86_400n },
        { version: 4, validUntil: NOW - 1n },
        { version: 2, validUntil: NOW + 86_400n, revoked: true },
      ],
    });
    const prepared = await prepare(
      "attest_departure",
      w.context("source", {
        lot: w.lot,
        evidenceVersionId: randomUUID(),
        validForDays: "30",
      }),
    );
    expect(prepared.plan.version).toBe("5");
    expect(prepared.signers).toStrictEqual([
      {
        role: "custodian",
        organisationId: UUIDS.source,
        method: "transaction",
        scope: "ATTEST_TRANSPORT",
      },
    ]);
  });

  it("only the lot's custodian attests", async () => {
    const w = await custodyWorld();
    await expect(
      prepare(
        "attest_departure",
        w.context("owner", { lot: w.lot, evidenceVersionId: randomUUID(), validForDays: "30" }),
      ),
    ).rejects.toMatchObject({ code: "NOT_AUTHORISED" });
  });
});
