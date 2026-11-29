// The relay's only view of the chain (live-lending.md §7). Every read is at `confirmed`.
import {
  type Address,
  createSolanaRpc,
  type EncodedAccount,
  fetchEncodedAccounts,
  getAddressDecoder,
  type MaybeEncodedAccount,
  type Signature,
} from "@solana/kit";

export interface ChainPort {
  genesisHash(): Promise<string>;
  slot(): Promise<bigint>;
  /** getBlockTime(slot()), never the server clock. */
  chainTime(): Promise<bigint>;
  blockHeight(): Promise<bigint>;
  latestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: bigint }>;
  /** getMultipleAccounts, at most 100 per call. */
  accounts(addresses: Address[]): Promise<MaybeEncodedAccount[]>;
  programAccounts(filters: {
    memcmp?: { offset: number; bytes: Address };
    dataSize: number;
  }): Promise<EncodedAccount[]>;
  lookupTable(address: Address): Promise<{ addresses: Address[]; lastExtendedSlot: bigint } | null>;
  /** skipPreflight true, maxRetries 0. */
  send(wireBase64: string): Promise<void>;
  /** searchTransactionHistory true. */
  status(signature: string): Promise<{
    slot: bigint;
    failed: unknown | null;
    confirmationStatus: "processed" | "confirmed" | "finalized" | null;
  } | null>;
  transaction(signature: string): Promise<{ slot: bigint; logs: string[] } | null>;
}

/** An RPC call failed or timed out: nothing was changed (CHAIN_UNAVAILABLE). */
export class ChainUnavailableError extends Error {
  constructor(cause: unknown) {
    super("CHAIN_UNAVAILABLE", { cause });
    this.name = "ChainUnavailableError";
  }
}

const TIMEOUT_MS = 10_000;
const CHAIN_TIME_TTL_MS = 5_000;
const LOOKUP_TABLE_PROGRAM = "AddressLookupTab1e1111111111111111111111111";
const THETIS_PROGRAM = "jGJpdjtoDUtXMjvc4UaEi1mBeFZKqVfe9jL8ireHMs3";

/** Waits before the second and third attempt. A public RPC answers 429 in bursts that pass in a
 * second or two; one refused read should not fail a command a person is waiting on. Only a 429 or
 * a 5xx answer is tried again: a timeout or any other error fails at once, so one call stays
 * within the timeout plus two seconds. */
const RETRY_WAITS_MS = [500, 1_500];
const TRANSIENT = /HTTP error \((429|5\d\d)\)/;

async function guarded<T>(read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await read(AbortSignal.timeout(TIMEOUT_MS));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const wait = TRANSIENT.test(message) ? RETRY_WAITS_MS[attempt] : undefined;
      console.warn("RPC call failed", {
        attempt: attempt + 1,
        retrying: wait !== undefined,
        message: message.replace(/https?:\/\/\S+/g, "<url>").slice(0, 160),
      });
      if (wait === undefined) throw new ChainUnavailableError(error);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

function tableFrom(data: Uint8Array) {
  const bytes = Buffer.from(data);
  if (bytes.length < 56 || (bytes.length - 56) % 32 !== 0 || bytes.readUInt32LE(0) !== 1)
    return null;
  const addresses: Address[] = [];
  for (let offset = 56; offset < bytes.length; offset += 32) {
    addresses.push(getAddressDecoder().decode(bytes.subarray(offset, offset + 32)));
  }
  return { addresses, lastExtendedSlot: bytes.readBigUInt64LE(12) };
}

export function rpcChain(url: string): ChainPort {
  const rpc = createSolanaRpc(url);
  const confirmed = { commitment: "confirmed" as const };
  let chainTimeAt: { time: bigint; readAt: number } | null = null;
  let chainTimePending: Promise<bigint> | null = null;
  const port: ChainPort = {
    genesisHash: () => guarded((abortSignal) => rpc.getGenesisHash().send({ abortSignal })),
    slot: () => guarded((abortSignal) => rpc.getSlot(confirmed).send({ abortSignal })),
    // Every open command page polls every 2 s and each poll asks for the chain time, which is two
    // RPC calls. A few open pages alone exceeded a public RPC's per-method limit (29 Nov), so one
    // reading serves all callers for CHAIN_TIME_TTL_MS, advanced by the wall clock. Texts expire
    // 30 s before their limit, so a reading a few seconds old never lets a late signature through.
    async chainTime() {
      const now = Date.now();
      if (chainTimeAt !== null && now - chainTimeAt.readAt < CHAIN_TIME_TTL_MS) {
        return chainTimeAt.time + BigInt(Math.floor((now - chainTimeAt.readAt) / 1000));
      }
      chainTimePending ??= (async () => {
        try {
          const slot = await port.slot();
          const time = await guarded(async (abortSignal) => {
            const read = await rpc.getBlockTime(slot).send({ abortSignal });
            if (read === null) throw new Error(`no block time for slot ${slot}`);
            return BigInt(read);
          });
          chainTimeAt = { time, readAt: Date.now() };
          return time;
        } finally {
          chainTimePending = null;
        }
      })();
      return chainTimePending;
    },
    blockHeight: () =>
      guarded((abortSignal) => rpc.getBlockHeight(confirmed).send({ abortSignal })),
    latestBlockhash: () =>
      guarded(async (abortSignal) => {
        const { value } = await rpc.getLatestBlockhash(confirmed).send({ abortSignal });
        return { blockhash: value.blockhash, lastValidBlockHeight: value.lastValidBlockHeight };
      }),
    accounts: (addresses) =>
      guarded(async (abortSignal) => {
        const out: MaybeEncodedAccount[] = [];
        for (let start = 0; start < addresses.length; start += 100) {
          out.push(
            ...(await fetchEncodedAccounts(rpc, addresses.slice(start, start + 100), {
              ...confirmed,
              abortSignal,
            })),
          );
        }
        return out;
      }),
    programAccounts: ({ memcmp, dataSize }) =>
      guarded(async (abortSignal) => {
        const filters = [
          { dataSize: BigInt(dataSize) },
          ...(memcmp
            ? [
                {
                  memcmp: {
                    offset: BigInt(memcmp.offset),
                    bytes: memcmp.bytes,
                    encoding: "base58" as const,
                  },
                },
              ]
            : []),
        ];
        const found = await rpc
          .getProgramAccounts(THETIS_PROGRAM as Address, {
            ...confirmed,
            encoding: "base64",
            filters: filters as never,
          })
          .send({ abortSignal });
        return (
          found as unknown as {
            pubkey: Address;
            account: {
              data: [string, string];
              owner: Address;
              lamports: bigint;
              executable: boolean;
              space: bigint;
            };
          }[]
        ).map(
          ({ pubkey, account }) =>
            ({
              address: pubkey,
              data: new Uint8Array(Buffer.from(account.data[0], "base64")),
              programAddress: account.owner,
              lamports: account.lamports,
              executable: account.executable,
              space: account.space,
            }) as unknown as EncodedAccount,
        );
      }),
    async lookupTable(address) {
      const [account] = await port.accounts([address]);
      if (!account?.exists || account.programAddress !== LOOKUP_TABLE_PROGRAM) return null;
      return tableFrom(account.data);
    },
    send: (wireBase64) =>
      guarded(async (abortSignal) => {
        await rpc
          .sendTransaction(wireBase64 as never, {
            encoding: "base64",
            skipPreflight: true,
            maxRetries: 0n,
          })
          .send({ abortSignal });
      }),
    status: (signature) =>
      guarded(async (abortSignal) => {
        const { value } = await rpc
          .getSignatureStatuses([signature as Signature], { searchTransactionHistory: true })
          .send({ abortSignal });
        const status = value[0];
        if (!status) return null;
        return {
          slot: status.slot,
          failed: status.err ?? null,
          confirmationStatus: status.confirmationStatus ?? null,
        };
      }),
    transaction: (signature) =>
      guarded(async (abortSignal) => {
        const found = await rpc
          .getTransaction(signature as Signature, {
            ...confirmed,
            encoding: "json",
            maxSupportedTransactionVersion: 0,
          })
          .send({ abortSignal });
        if (!found) return null;
        return { slot: found.slot, logs: [...(found.meta?.logMessages ?? [])] };
      }),
  };
  return port;
}
