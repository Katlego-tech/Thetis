// Test helper: an in-memory stand-in for the two Supabase clients the command lifecycle reads and
// writes (the `commands` row and the instance's lookup table), with the compare-and-set on
// `revision` the real update does, and a relay whose chain and sponsor record what they receive.
import {
  type Address,
  getBase64Decoder,
  getBase64Encoder,
  getTransactionDecoder,
  getTransactionEncoder,
  type KeyPairSigner,
  signBytes,
  type Transaction,
} from "@solana/kit";
import type { Caller, Relay } from "../src/commands/lifecycle.ts";
import type { CommandRow } from "../src/commands/views.ts";

export const COMMAND_ID = "6f1c4a52-0d3e-4c4b-9b7e-2a1f0c9d8e7a";

/** A submitted-or-pending command row; every field is a throwaway. */
export function commandRow(overrides: Partial<CommandRow> = {}): CommandRow {
  return {
    id: COMMAND_ID,
    network: "devnet",
    program_id: "jGJpdjtoDUtXMjvc4UaEi1mBeFZKqVfe9jL8ireHMs3",
    protocol: "G9GNDdbYKQY14xv1xgNw1D6EY8SFnZxgHrDBdEbHsoo3",
    kind: "close_loan",
    status: "awaiting_signatures",
    created_by: "user",
    initiator_org: "0b9f4d2e-3c1a-4f6e-9d8b-7a6c5e4d3b2a",
    parties: [],
    lot: null,
    facility: null,
    loan: null,
    intent: null,
    payment: null,
    args: {},
    plan: {},
    fields: [],
    text_version: 1,
    message_base64: null,
    message_sha256: null,
    valid_until: null,
    signers: [
      {
        role: "borrower",
        organisationId: "0b9f4d2e-3c1a-4f6e-9d8b-7a6c5e4d3b2a",
        method: "transaction",
        scope: "0",
      },
    ],
    signatures: [],
    pending_message_base64: null,
    pending_wallet: null,
    pending_last_valid_block_height: null,
    transaction_base64: null,
    transaction_signature: null,
    last_valid_block_height: null,
    sends: 0,
    error_code: null,
    error_detail: null,
    outcome: null,
    confirmed_slot: null,
    confirmed_commitment: null,
    revision: 1,
    created_at: "2026-11-29T00:00:00.000Z",
    updated_at: "2026-11-29T00:00:00.000Z",
    ...overrides,
  };
}

/** The caller and service clients over one row. `patches` lists every update that applied. */
export function commandStore(initial: CommandRow, lookupTable: Address) {
  const state = { row: initial, patches: [] as Partial<CommandRow>[] };
  const client = {
    from(name: string) {
      if (name === "relay_lookup_tables") {
        const table = {
          select: () => table,
          eq: () => table,
          single: async () => ({ data: { address: lookupTable }, error: null }),
        };
        return table;
      }
      const read = {
        select: () => read,
        eq: () => read,
        maybeSingle: async () => ({ data: state.row, error: null }),
        single: async () => ({ data: state.row, error: null }),
        update(patch: Partial<CommandRow>) {
          const filters: Record<string, unknown> = {};
          const write = {
            eq(column: string, value: unknown) {
              filters[column] = value;
              return write;
            },
            async select() {
              if (filters.id !== state.row.id || filters.revision !== state.row.revision) {
                return { data: [], error: null };
              }
              state.row = { ...state.row, ...patch };
              state.patches.push(patch);
              return { data: [state.row], error: null };
            },
          };
          return write;
        },
      };
      return read;
    },
  };
  const caller: Caller = {
    userId: "user",
    caller: client as unknown as Caller["caller"],
    service: client as unknown as Caller["caller"],
  };
  return { caller, state };
}

type Status = Awaited<ReturnType<Relay["chain"]["status"]>>;

/** A relay that records what it is given. Its sponsor adds a real fee-payer signature to the wire
 * it receives, as the sponsor service does; its chain answers every status read with `status`. */
export function recordingRelay(options: {
  sponsor: { address: Address; privateKey: KeyPairSigner["keyPair"]["privateKey"] };
  status: Status;
}) {
  const signed: string[] = [];
  const sent: string[] = [];
  const relay: Relay = {
    network: "devnet",
    programId: "jGJpdjtoDUtXMjvc4UaEi1mBeFZKqVfe9jL8ireHMs3" as Address,
    protocol: "G9GNDdbYKQY14xv1xgNw1D6EY8SFnZxgHrDBdEbHsoo3" as Address,
    chain: {
      blockHeight: async () => 0n,
      chainTime: async () => 0n,
      send: async (wire: string) => {
        sent.push(wire);
      },
      status: async () => options.status,
    } as unknown as Relay["chain"],
    sponsor: {
      address: async () => options.sponsor.address,
      sign: async (wire: string) => {
        signed.push(wire);
        const transaction = getTransactionDecoder().decode(getBase64Encoder().encode(wire));
        const signature = await signBytes(options.sponsor.privateKey, transaction.messageBytes);
        const withSponsor = {
          ...transaction,
          signatures: { ...transaction.signatures, [options.sponsor.address]: signature },
        } as unknown as Transaction;
        return getBase64Decoder().decode(getTransactionEncoder().encode(withSponsor));
      },
    },
    sleep: async () => {},
    now: () => 0,
  };
  return { relay, signed, sent };
}
