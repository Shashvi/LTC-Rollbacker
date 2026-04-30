import { DUST_THRESHOLD_SAT } from '../constants/network.const';
import type { Utxo } from '../models/wallet.models';

// ─── P2WPKH vsize constants ───────────────────────────────────────────────────
//
// Segwit transaction structure (vsize = ceil(weight / 4)):
//
//   Base (non-witness) weight × 4:
//     version       4  × 4 = 16
//     vin count     1  × 4 =  4
//     vout count    1  × 4 =  4
//     locktime      4  × 4 = 16
//                         = 40
//   Segwit overhead weight × 1 (discounted):
//     marker+flag   2  × 1 =  2
//
//   Per P2WPKH input:
//     outpoint(36) + scriptLen(1) + sequence(4) = 41 × 4 = 164 (non-witness)
//     witness_stack_count(1) + sig_len(1) + DER_sig(≤72) + pk_len(1) + pk(33)
//       = 108 × 1 = 108 (witness)
//     input weight = 272  →  68 vbytes
//
//   Per output:
//     value(8) + scriptLen_varint(1) + script = (9 + scriptLen) vbytes
//     P2WPKH  script = OP_0 PUSH20 <20-byte hash>           = 22 bytes → 31 vbytes
//     P2PKH   script = OP_DUP OP_HASH160 PUSH20 <20> OP_EQ… = 25 bytes → 34 vbytes
//     P2SH    script = OP_HASH160 PUSH20 <20> OP_EQUAL      = 23 bytes → 32 vbytes
//
//   Overhead vbytes = (40 + 2) / 4 = 10.5
//
// Summary: vsize = ceil( inputs×68 + recipientOut + changeOuts×31 + 10.5 )
//   where change outputs are always P2WPKH (wallet internal addresses).

export const INPUT_VBYTES         = 68   as const;
export const OUTPUT_VBYTES        = 31   as const;  // P2WPKH — used for change outputs
export const BASE_VBYTES          = 10.5 as const;

// Script byte lengths for common output types
export const P2WPKH_SCRIPT_LEN    = 22   as const;  // OP_0 PUSH20 <hash>
export const P2PKH_SCRIPT_LEN     = 25   as const;  // OP_DUP OP_HASH160 PUSH20 <hash> OP_EQUALVERIFY OP_CHECKSIG
export const P2SH_SCRIPT_LEN      = 23   as const;  // OP_HASH160 PUSH20 <hash> OP_EQUAL

// Converts a scriptpubkey byte length into the vbyte cost of that output.
export function outputVbytes(scriptLen: number): number {
  return 9 + scriptLen; // value(8) + varint scriptLen(1) + script
}

// ─── Core estimation functions ────────────────────────────────────────────────
//
// recipientScriptLen — byte length of the recipient's scriptpubkey.
// Defaults to P2WPKH (22) for backwards compat; callers that know the address
// type MUST pass the actual length to avoid fee underestimation on legacy addrs.
//
// Change outputs are always P2WPKH (OUTPUT_VBYTES = 31); recipient output size
// is variable so it is separated out.

export function estimateVsize(
  inputs:             number,
  outputs:            number,
  recipientScriptLen: number = P2WPKH_SCRIPT_LEN,
): number {
  const recipientVb = outputVbytes(recipientScriptLen);
  const changeCount = Math.max(0, outputs - 1);
  return Math.ceil(inputs * INPUT_VBYTES + recipientVb + changeCount * OUTPUT_VBYTES + BASE_VBYTES);
}

export function estimateFee(
  inputs:             number,
  outputs:            number,
  feeRateSatPerVb:    number,
  recipientScriptLen: number = P2WPKH_SCRIPT_LEN,
): number {
  return Math.ceil(estimateVsize(inputs, outputs, recipientScriptLen) * feeRateSatPerVb);
}

// ─── Coin selection result ────────────────────────────────────────────────────

export interface CoinSelection {
  /** Chosen UTXOs in descending-value order */
  readonly inputs:    ReadonlyArray<Utxo>;
  /** Miner fee in satoshis */
  readonly feeSat:    number;
  /** Change returned to wallet. 0 when dust was donated to fee. */
  readonly changeSat: number;
  /** Estimated virtual size of the final transaction */
  readonly vsize:     number;
  /** True when the change amount was below DUST_THRESHOLD and folded into fee */
  readonly dustFolded: boolean;
}

// ─── Selection algorithm: Largest-First ───────────────────────────────────────
//
// Invariant maintained on every iteration:
//   accumulated ≥ targetAmountSat + fee(selected.length, outputCount)
//
// Output count starts at 2 (recipient + change). When the candidate change
// would be dust, we collapse to 1 output and donate the excess to the miner.

export function selectUtxos(
  utxos:              ReadonlyArray<Utxo>,
  targetAmountSat:    number,
  feeRateSatPerVb:    number,
  recipientScriptLen: number = P2WPKH_SCRIPT_LEN,
): CoinSelection {
  if (targetAmountSat <= 0) {
    throw new Error('COIN_SELECTION_INVALID_AMOUNT');
  }

  // Sort descending; never mutate the caller's array
  const sorted = [...utxos].sort((a, b) => b.valueSat - a.valueSat);

  const selected: Utxo[] = [];
  let accumulated = 0;

  for (const utxo of sorted) {
    selected.push(utxo);
    accumulated += utxo.valueSat;

    const n = selected.length;

    // ── Probe with 2 outputs (recipient + change) ─────────────────────────
    const fee2    = estimateFee(n, 2, feeRateSatPerVb, recipientScriptLen);
    const change2 = accumulated - targetAmountSat - fee2;

    if (accumulated >= targetAmountSat + fee2) {
      if (change2 < DUST_THRESHOLD_SAT) {
        // Change is sub-dust — fold into miner fee and use 1 output.
        return {
          inputs:     selected,
          feeSat:     accumulated - targetAmountSat,
          changeSat:  0,
          vsize:      estimateVsize(n, 1, recipientScriptLen),
          dustFolded: true,
        };
      }

      // ── Normal path: 2 outputs ────────────────────────────────────────
      return {
        inputs:     selected,
        feeSat:     fee2,
        changeSat:  change2,
        vsize:      estimateVsize(n, 2, recipientScriptLen),
        dustFolded: false,
      };
    }
  }

  throw new Error('COIN_SELECTION_INSUFFICIENT_FUNDS');
}

// ─── Max-send helper (no coin selection — sweep all) ─────────────────────────

export interface MaxSendEstimate {
  /** Spendable amount after fee; 0 if balance cannot cover fee */
  readonly amountSat: number;
  readonly feeSat:    number;
  readonly vsize:     number;
}

export function estimateMaxSend(
  utxos:              ReadonlyArray<Utxo>,
  feeRateSatPerVb:    number,
  recipientScriptLen: number = P2WPKH_SCRIPT_LEN,
): MaxSendEstimate {
  if (utxos.length === 0) {
    return { amountSat: 0, feeSat: 0, vsize: 0 };
  }

  const totalSat = utxos.reduce((s, u) => s + u.valueSat, 0);
  const vsize    = estimateVsize(utxos.length, 1, recipientScriptLen);
  const feeSat   = Math.ceil(vsize * feeRateSatPerVb);

  return {
    amountSat: Math.max(0, totalSat - feeSat),
    feeSat,
    vsize,
  };
}
