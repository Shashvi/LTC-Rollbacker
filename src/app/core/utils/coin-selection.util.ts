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
//   Per P2WPKH output:
//     value(8) + scriptLen(1) + OP_0(1) + PUSH20(1) + keyHash(20) = 31 bytes × 4 = 124
//     output vbytes = 31
//
//   Overhead vbytes = (40 + 2) / 4 = 10.5
//
// Summary: vsize = ceil( inputs×68 + outputs×31 + 10.5 )

export const INPUT_VBYTES    = 68   as const;
export const OUTPUT_VBYTES   = 31   as const;
export const BASE_VBYTES     = 10.5 as const;

// ─── Core estimation functions ────────────────────────────────────────────────

export function estimateVsize(inputs: number, outputs: number): number {
  return Math.ceil(inputs * INPUT_VBYTES + outputs * OUTPUT_VBYTES + BASE_VBYTES);
}

export function estimateFee(inputs: number, outputs: number, feeRateSatPerVb: number): number {
  return Math.ceil(estimateVsize(inputs, outputs) * feeRateSatPerVb);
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
  utxos:           ReadonlyArray<Utxo>,
  targetAmountSat: number,
  feeRateSatPerVb: number,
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
    const fee2      = estimateFee(n, 2, feeRateSatPerVb);
    const change2   = accumulated - targetAmountSat - fee2;

    if (accumulated >= targetAmountSat + fee2) {
      if (change2 < DUST_THRESHOLD_SAT) {
        // Change is sub-dust — fold into miner fee and use 1 output.
        // The tx is smaller without the change output; report the correct vsize.
        return {
          inputs:      selected,
          feeSat:      accumulated - targetAmountSat, // all residual → fee
          changeSat:   0,
          vsize:       estimateVsize(n, 1),
          dustFolded:  true,
        };
      }

      // ── Normal path: 2 outputs ────────────────────────────────────────
      return {
        inputs:     selected,
        feeSat:     fee2,
        changeSat:  change2,
        vsize:      estimateVsize(n, 2),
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
  utxos:           ReadonlyArray<Utxo>,
  feeRateSatPerVb: number,
): MaxSendEstimate {
  if (utxos.length === 0) {
    return { amountSat: 0, feeSat: 0, vsize: 0 };
  }

  const totalSat = utxos.reduce((s, u) => s + u.valueSat, 0);
  const vsize    = estimateVsize(utxos.length, 1); // 1 output: sweep, no change
  const feeSat   = Math.ceil(vsize * feeRateSatPerVb);

  return {
    amountSat: Math.max(0, totalSat - feeSat),
    feeSat,
    vsize,
  };
}
