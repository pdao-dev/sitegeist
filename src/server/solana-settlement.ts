import bs58 from "bs58";
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";

import type { TriggerCondition } from "../shared/types.js";

export const SOLANA_DEVNET_RPC_URL = "https://api.devnet.solana.com";
export const DEFAULT_REWARD_LAMPORTS = 1_000_000;
export const MEMO_PROGRAM_ID = new PublicKey(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
);

export type SolanaSettlementConfig = {
  enabled: boolean;
  cluster: "devnet";
  rpcUrl: typeof SOLANA_DEVNET_RPC_URL;
  privateKeyBase58?: string;
  recipient?: string;
  expectedPayer?: string;
  lamports: number;
};

export type SolanaSettlementEvidence = {
  investigationId: string;
  counterexampleFingerprint: string;
  minimalTrigger: readonly TriggerCondition[];
};

export type SolanaSettlementReceipt = {
  cluster: "devnet";
  status: "confirmed" | "failed" | "disabled";
  lamports: number;
  payer?: string;
  recipient?: string;
  memo?: string;
  signature?: string;
  explorerUrl?: string;
  error?: string;
};

export type SolanaSendTransaction = (input: {
  rpcUrl: typeof SOLANA_DEVNET_RPC_URL;
  transaction: Transaction;
  payer: Keypair;
}) => Promise<string>;

type SettlementOptions = {
  config?: SolanaSettlementConfig;
  sendTransaction?: SolanaSendTransaction;
};

function optionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function parseLamports(value: string | undefined): number {
  if (value === undefined || value.trim() === "") {
    return DEFAULT_REWARD_LAMPORTS;
  }

  if (!/^\d+$/.test(value.trim())) {
    throw new Error("SOLANA_REWARD_LAMPORTS must be a positive integer.");
  }

  const lamports = Number(value);
  if (!Number.isSafeInteger(lamports) || lamports <= 0) {
    throw new Error("SOLANA_REWARD_LAMPORTS must be a positive integer.");
  }
  return lamports;
}

export function loadSolanaSettlementConfig(
  environment: NodeJS.ProcessEnv = process.env,
): SolanaSettlementConfig {
  const configuredCluster = optionalString(environment.SOLANA_CLUSTER);
  if (configuredCluster !== undefined && configuredCluster !== "devnet") {
    throw new Error("Only the Solana devnet cluster is supported.");
  }

  const configuredRpcUrl = optionalString(environment.SOLANA_RPC_URL);
  if (
    configuredRpcUrl !== undefined &&
    configuredRpcUrl.replace(/\/$/, "") !== SOLANA_DEVNET_RPC_URL
  ) {
    throw new Error("Only the canonical Solana devnet RPC is supported.");
  }

  const privateKeyBase58 = optionalString(
    environment.SOLANA_PRIVATE_KEY_BASE58,
  );
  const recipient = optionalString(environment.SOLANA_REWARD_RECIPIENT);
  const expectedPayer = optionalString(environment.SOLANA_EXPECTED_PAYER);

  return {
    enabled: environment.SITEGEIST_ENABLE_SOLANA === "true",
    cluster: "devnet",
    rpcUrl: SOLANA_DEVNET_RPC_URL,
    ...(privateKeyBase58 === undefined ? {} : { privateKeyBase58 }),
    ...(recipient === undefined ? {} : { recipient }),
    ...(expectedPayer === undefined ? {} : { expectedPayer }),
    lamports: parseLamports(environment.SOLANA_REWARD_LAMPORTS),
  };
}

function compactMemoToken(value: string, maxLength: number): string {
  return value
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .slice(0, maxLength);
}

export function buildSettlementMemo(
  evidence: SolanaSettlementEvidence,
): string {
  const investigation = compactMemoToken(evidence.investigationId, 64);
  const fingerprint = compactMemoToken(
    evidence.counterexampleFingerprint,
    64,
  );
  const trigger = evidence.minimalTrigger
    .map(
      ({ key, value }) =>
        `${compactMemoToken(key, 16)}:${compactMemoToken(String(value), 24)}`,
    )
    .join(",");

  return `sitegeist:v1|i=${investigation || "unknown"}|f=${fingerprint || "unknown"}|t=${trigger || "none"}`;
}

export function parsePhantomBase58Keypair(encodedSecret: string): Keypair {
  try {
    const decoded = bs58.decode(encodedSecret.trim());
    if (decoded.length !== 64) {
      throw new Error("invalid secret length");
    }
    return Keypair.fromSecretKey(decoded);
  } catch {
    throw new Error("The Solana payer secret is not a valid Phantom base58 key.");
  }
}

function safePublicKey(value: string, label: string): PublicKey {
  try {
    return new PublicKey(value);
  } catch {
    throw new Error(`${label} is not a valid Solana public key.`);
  }
}

async function defaultSendTransaction(input: {
  rpcUrl: typeof SOLANA_DEVNET_RPC_URL;
  transaction: Transaction;
  payer: Keypair;
}): Promise<string> {
  const connection = new Connection(input.rpcUrl, "confirmed");
  return sendAndConfirmTransaction(
    connection,
    input.transaction,
    [input.payer],
    {
      commitment: "confirmed",
      preflightCommitment: "confirmed",
    },
  );
}

function safeErrorMessage(error: unknown, secret?: string): string {
  const message =
    error instanceof Error ? error.message : "Solana settlement failed.";
  const redacted = secret ? message.split(secret).join("[redacted]") : message;
  return redacted.slice(0, 300);
}

function receiptBase(config: SolanaSettlementConfig): Pick<
  SolanaSettlementReceipt,
  "cluster" | "lamports"
> &
  Partial<Pick<SolanaSettlementReceipt, "recipient">> {
  return {
    cluster: "devnet",
    lamports: config.lamports,
    ...(config.recipient === undefined
      ? {}
      : { recipient: config.recipient }),
  };
}

export async function settleSolanaReward(
  evidence: SolanaSettlementEvidence,
  options: SettlementOptions = {},
): Promise<SolanaSettlementReceipt> {
  let config: SolanaSettlementConfig;
  try {
    config = options.config ?? loadSolanaSettlementConfig();
  } catch (error) {
    return {
      cluster: "devnet",
      status: "failed",
      lamports: DEFAULT_REWARD_LAMPORTS,
      error: safeErrorMessage(error),
    };
  }

  const base = receiptBase(config);
  if (!config.enabled) {
    return { ...base, status: "disabled" };
  }

  try {
    if (!config.privateKeyBase58) {
      throw new Error("The Solana payer secret is not configured.");
    }
    if (!config.recipient) {
      throw new Error("The Solana reward recipient is not configured.");
    }
    if (config.cluster !== "devnet" || config.rpcUrl !== SOLANA_DEVNET_RPC_URL) {
      throw new Error("Only the Solana devnet cluster is supported.");
    }
    if (!Number.isSafeInteger(config.lamports) || config.lamports <= 0) {
      throw new Error("The Solana reward amount must be a positive integer.");
    }

    const payer = parsePhantomBase58Keypair(config.privateKeyBase58);
    const payerAddress = payer.publicKey.toBase58();
    const recipient = safePublicKey(config.recipient, "Reward recipient");

    if (config.expectedPayer) {
      const expectedPayer = safePublicKey(
        config.expectedPayer,
        "Expected payer",
      ).toBase58();
      if (payerAddress !== expectedPayer) {
        throw new Error(
          "The configured Solana payer does not match SOLANA_EXPECTED_PAYER.",
        );
      }
    }

    const memo = buildSettlementMemo(evidence);
    const transaction = new Transaction({ feePayer: payer.publicKey }).add(
      SystemProgram.transfer({
        fromPubkey: payer.publicKey,
        toPubkey: recipient,
        lamports: config.lamports,
      }),
      new TransactionInstruction({
        keys: [],
        programId: MEMO_PROGRAM_ID,
        data: Buffer.from(memo, "utf8"),
      }),
    );
    const signature = await (options.sendTransaction ?? defaultSendTransaction)(
      {
        rpcUrl: config.rpcUrl,
        transaction,
        payer,
      },
    );

    return {
      ...base,
      status: "confirmed",
      payer: payerAddress,
      recipient: recipient.toBase58(),
      memo,
      signature,
      explorerUrl: `https://explorer.solana.com/tx/${encodeURIComponent(signature)}?cluster=devnet`,
    };
  } catch (error) {
    return {
      ...base,
      status: "failed",
      error: safeErrorMessage(error, config.privateKeyBase58),
    };
  }
}
