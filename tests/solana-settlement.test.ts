import bs58 from "bs58";
import {
  Keypair,
  SystemInstruction,
  SystemProgram,
} from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";

import {
  DEFAULT_REWARD_LAMPORTS,
  MEMO_PROGRAM_ID,
  SOLANA_DEVNET_RPC_URL,
  buildSettlementMemo,
  loadSolanaSettlementConfig,
  parsePhantomBase58Keypair,
  settleSolanaReward,
  type SolanaSettlementConfig,
  type SolanaSettlementEvidence,
} from "../src/server/solana-settlement.js";

const evidence: SolanaSettlementEvidence = {
  investigationId: "investigation-123",
  counterexampleFingerprint: "abcdef0123456789abcdef0123456789",
  minimalTrigger: [
    { key: "region", value: "KR" },
    { key: "device", value: "mobile" },
    { key: "referrer", value: "google" },
  ],
};

function fakeKeypair(seedByte: number): Keypair {
  return Keypair.fromSeed(new Uint8Array(32).fill(seedByte));
}

function enabledConfig(
  payer: Keypair,
  recipient: Keypair,
): SolanaSettlementConfig {
  return {
    enabled: true,
    cluster: "devnet",
    rpcUrl: SOLANA_DEVNET_RPC_URL,
    privateKeyBase58: bs58.encode(payer.secretKey),
    expectedPayer: payer.publicKey.toBase58(),
    recipient: recipient.publicKey.toBase58(),
    lamports: DEFAULT_REWARD_LAMPORTS,
  };
}

describe("Solana devnet settlement", () => {
  it("is opt-in and fixed to the canonical devnet RPC", () => {
    expect(loadSolanaSettlementConfig({})).toEqual({
      enabled: false,
      cluster: "devnet",
      rpcUrl: SOLANA_DEVNET_RPC_URL,
      lamports: DEFAULT_REWARD_LAMPORTS,
    });

    expect(() =>
      loadSolanaSettlementConfig({
        SITEGEIST_ENABLE_SOLANA: "true",
        SOLANA_CLUSTER: "mainnet-beta",
      }),
    ).toThrow("Only the Solana devnet cluster is supported.");
    expect(() =>
      loadSolanaSettlementConfig({
        SITEGEIST_ENABLE_SOLANA: "true",
        SOLANA_RPC_URL: "https://api.mainnet-beta.solana.com",
      }),
    ).toThrow("Only the canonical Solana devnet RPC is supported.");
  });

  it("parses a Phantom-style base58 secret without exposing it", () => {
    const payer = fakeKeypair(7);
    const encoded = bs58.encode(payer.secretKey);

    expect(parsePhantomBase58Keypair(encoded).publicKey.toBase58()).toBe(
      payer.publicKey.toBase58(),
    );
    expect(() => parsePhantomBase58Keypair(`${encoded}broken`)).toThrow(
      "The Solana payer secret is not a valid Phantom base58 key.",
    );
  });

  it("builds a transfer and compact evidence memo, then returns explorer metadata", async () => {
    const payer = fakeKeypair(11);
    const recipient = fakeKeypair(12);
    const sendTransaction = vi.fn(async ({ transaction }) => {
      expect(transaction.instructions).toHaveLength(2);
      expect(transaction.instructions[0]?.programId.equals(SystemProgram.programId))
        .toBe(true);

      const transfer = SystemInstruction.decodeTransfer(
        transaction.instructions[0]!,
      );
      expect(transfer.fromPubkey.toBase58()).toBe(payer.publicKey.toBase58());
      expect(transfer.toPubkey.toBase58()).toBe(
        recipient.publicKey.toBase58(),
      );
      expect(Number(transfer.lamports)).toBe(DEFAULT_REWARD_LAMPORTS);

      const memoInstruction = transaction.instructions[1]!;
      expect(memoInstruction.programId.equals(MEMO_PROGRAM_ID)).toBe(true);
      expect(memoInstruction.data.toString("utf8")).toBe(
        buildSettlementMemo(evidence),
      );
      return "fake-devnet-signature";
    });

    const receipt = await settleSolanaReward(evidence, {
      config: enabledConfig(payer, recipient),
      sendTransaction,
    });

    expect(sendTransaction).toHaveBeenCalledOnce();
    expect(receipt).toEqual({
      cluster: "devnet",
      status: "confirmed",
      lamports: DEFAULT_REWARD_LAMPORTS,
      payer: payer.publicKey.toBase58(),
      recipient: recipient.publicKey.toBase58(),
      memo: buildSettlementMemo(evidence),
      signature: "fake-devnet-signature",
      explorerUrl:
        "https://explorer.solana.com/tx/fake-devnet-signature?cluster=devnet",
    });
  });

  it("does not send when the derived payer does not match the expected address", async () => {
    const payer = fakeKeypair(21);
    const recipient = fakeKeypair(22);
    const config = enabledConfig(payer, recipient);
    config.expectedPayer = fakeKeypair(23).publicKey.toBase58();
    const sendTransaction = vi.fn(async () => "must-not-send");

    const receipt = await settleSolanaReward(evidence, {
      config,
      sendTransaction,
    });

    expect(sendTransaction).not.toHaveBeenCalled();
    expect(receipt.status).toBe("failed");
    expect(receipt.error).toBe(
      "The configured Solana payer does not match SOLANA_EXPECTED_PAYER.",
    );
    expect(receipt.error).not.toContain(config.privateKeyBase58!);
  });

  it("redacts the payer secret from a transaction error", async () => {
    const payer = fakeKeypair(31);
    const recipient = fakeKeypair(32);
    const config = enabledConfig(payer, recipient);
    const sendTransaction = vi.fn(async () => {
      throw new Error(`rejected ${config.privateKeyBase58}`);
    });

    const receipt = await settleSolanaReward(evidence, {
      config,
      sendTransaction,
    });

    expect(receipt.status).toBe("failed");
    expect(receipt.error).toBe("rejected [redacted]");
    expect(receipt.error).not.toContain(config.privateKeyBase58!);
  });

  it("returns disabled metadata without reading or sending a key", async () => {
    const sendTransaction = vi.fn(async () => "must-not-send");
    const receipt = await settleSolanaReward(evidence, {
      config: {
        enabled: false,
        cluster: "devnet",
        rpcUrl: SOLANA_DEVNET_RPC_URL,
        lamports: DEFAULT_REWARD_LAMPORTS,
      },
      sendTransaction,
    });

    expect(receipt).toEqual({
      cluster: "devnet",
      status: "disabled",
      lamports: DEFAULT_REWARD_LAMPORTS,
    });
    expect(sendTransaction).not.toHaveBeenCalled();
  });
});
