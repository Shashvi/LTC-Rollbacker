import { Injectable, computed, inject } from '@angular/core';
import * as bitcoin from 'bitcoinjs-lib';

import { LITECOIN, RBF_SEQUENCE, DUST_THRESHOLD_SAT } from '../constants/network.const';
import {
  selectUtxos,
  estimateMaxSend,
  estimateVsize,
  estimateFee,
  P2PKH_SCRIPT_LEN,
  P2WPKH_SCRIPT_LEN,
} from '../utils/coin-selection.util';
import type { CoinSelection, MaxSendEstimate } from '../utils/coin-selection.util';
import { WalletService }       from './wallet.service';
import { NetworkQueryService } from './network-query.service';
import type { FeeRates }       from '../models/blockbook.models';
import type { DerivedAddress, Utxo } from '../models/wallet.models';

// ─── Public types ─────────────────────────────────────────────────────────────

export interface BuildTxParams {
  /** Recipient Litecoin address (any valid format: ltc1q…, L…, M…) */
  readonly toAddress:       string;
  /**
   * Amount to send in satoshis.
   * Ignored when isMax === true — use estimateMaxSend() to compute it first
   * and display it to the user, then set isMax: true to sweep.
   */
  readonly amountSat:       number;
  readonly feeRateSatPerVb: number;
  /** When true, sweeps all confirmed UTXOs to toAddress with a single output */
  readonly isMax:           boolean;
}

export interface BuiltTransaction {
  /** Unsigned PSBT ready for signAndFinalize() */
  readonly psbt:      bitcoin.Psbt;
  /** UTXOs consumed, in psbt-input order. Required by signAndFinalize(). */
  readonly inputs:    ReadonlyArray<Utxo>;
  /** Change address added to psbt output[1], null on isMax / dust-folded sends */
  readonly changeAddr: DerivedAddress | null;
  readonly feeSat:    number;
  readonly changeSat: number;
  readonly amountSat: number;
  readonly vsize:     number;
  readonly dustFolded: boolean;
}

export interface SignedTx {
  readonly hex:       string;
  readonly txid:      string;
  readonly feeSat:    number;
  readonly vsize:     number;
  readonly amountSat: number;
}

// Re-export for convenience — UI components can import from one place
export type { MaxSendEstimate, CoinSelection };

// ─── Fee-rate shorthand helpers ───────────────────────────────────────────────

export interface FeeQuote {
  /** Estimated fee at the given rate */
  readonly feeSat:   number;
  readonly vsize:    number;
  readonly satPerVb: number;
}

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable({ providedIn: 'root' })
export class TxBuilderService {

  private readonly wallet  = inject(WalletService);
  private readonly network = inject(NetworkQueryService);

  // ── Convenience signals for the send UI ──────────────────────────────────

  /** Confirmed UTXOs only — coin selection never spends unconfirmed inputs */
  readonly confirmedUtxos = computed<ReadonlyArray<Utxo>>(() =>
    this.wallet.state().utxos.filter(u => u.confirmed)
  );

  readonly confirmedBalance = computed<number>(() =>
    this.confirmedUtxos().reduce((s, u) => s + u.valueSat, 0)
  );

  readonly currentFeeRates = computed<FeeRates>(() => this.network.feeRates());

  // ── Recipient script length ───────────────────────────────────────────────

  /**
   * Returns the scriptpubkey byte length for the given address.
   * Used to size the recipient output accurately in fee estimation.
   * Falls back to P2PKH_SCRIPT_LEN (25, the largest common case) when the
   * address cannot be decoded — guarantees the fee is never underestimated.
   */
  recipientScriptLen(address: string): number {
    try {
      return bitcoin.address.toOutputScript(address, LITECOIN).length;
    } catch {
      return P2PKH_SCRIPT_LEN;
    }
  }

  // ── Fee quoting ───────────────────────────────────────────────────────────

  /**
   * Quick fee preview for the UI without running full coin selection.
   * Assumes 1 input and 2 outputs (typical send). Pass the recipient address
   * for an accurate estimate; omit to get a conservative P2PKH-sized estimate.
   */
  quoteFee(feeRateSatPerVb: number, recipientAddress?: string): FeeQuote {
    const scriptLen = recipientAddress ? this.recipientScriptLen(recipientAddress) : P2PKH_SCRIPT_LEN;
    const vsize     = estimateVsize(1, 2, scriptLen);
    return { feeSat: estimateFee(1, 2, feeRateSatPerVb, scriptLen), vsize, satPerVb: feeRateSatPerVb };
  }

  quoteFeeForSelection(selection: CoinSelection, feeRateSatPerVb: number): FeeQuote {
    return { feeSat: selection.feeSat, vsize: selection.vsize, satPerVb: feeRateSatPerVb };
  }

  // ── estimateMaxSend ───────────────────────────────────────────────────────

  /**
   * Returns the maximum spendable amount at a given fee rate.
   * Pass the recipient address so the single sweep output is sized correctly.
   */
  estimateMaxSend(feeRateSatPerVb: number, recipientAddress?: string): MaxSendEstimate {
    const scriptLen = recipientAddress ? this.recipientScriptLen(recipientAddress) : P2WPKH_SCRIPT_LEN;
    return estimateMaxSend(this.confirmedUtxos(), feeRateSatPerVb, scriptLen);
  }

  // ── buildTransaction ──────────────────────────────────────────────────────

  /**
   * Performs coin selection, constructs a PSBT with RBF on every input,
   * and attaches a change output only when change ≥ DUST_THRESHOLD_SAT.
   *
   * Throws:
   *   INVALID_ADDRESS        — toAddress is not a valid Litecoin address
   *   INSUFFICIENT_FUNDS     — confirmed UTXOs cannot cover amount + fee
   *   NO_CHANGE_ADDRESS      — wallet has no derived change address (shouldn't happen)
   *   WALLET_NOT_READY       — wallet status is not 'ready'
   */
  buildTransaction(params: BuildTxParams): BuiltTransaction {
    const { toAddress, feeRateSatPerVb, isMax } = params;
    let   { amountSat } = params;

    if (this.wallet.state().status !== 'ready') {
      throw new Error('WALLET_NOT_READY');
    }

    // ── Validate recipient address & resolve script length ────────────────
    let recipientScript: Buffer;
    try {
      recipientScript = bitcoin.address.toOutputScript(toAddress, LITECOIN);
    } catch {
      throw new Error(`INVALID_ADDRESS: ${toAddress}`);
    }
    const scriptLen = recipientScript.length;

    const utxos = this.confirmedUtxos();

    if (utxos.length === 0) {
      throw new Error('INSUFFICIENT_FUNDS');
    }

    // ── Coin selection ─────────────────────────────────────────────────────
    let selection: CoinSelection;
    let changeAddr: DerivedAddress | null = null;

    if (isMax) {
      // Sweep path: consume ALL confirmed UTXOs, single output, no change.
      const totalIn  = utxos.reduce((s, u) => s + u.valueSat, 0);
      const vsize    = estimateVsize(utxos.length, 1, scriptLen);
      const feeSat   = Math.ceil(vsize * feeRateSatPerVb);
      const sweepAmt = totalIn - feeSat;

      if (sweepAmt <= 0) throw new Error('INSUFFICIENT_FUNDS');

      amountSat = sweepAmt;

      selection = {
        inputs:     [...utxos],
        feeSat,
        changeSat:  0,
        vsize,
        dustFolded: false,
      };
    } else {
      if (amountSat <= 0) throw new Error('INVALID_AMOUNT');
      selection = selectUtxos(utxos, amountSat, feeRateSatPerVb, scriptLen);
    }

    // ── Fetch change address (before building psbt, so we fail fast) ───────
    if (selection.changeSat >= DUST_THRESHOLD_SAT) {
      changeAddr = this.wallet.changeAddress();
      if (!changeAddr) throw new Error('NO_CHANGE_ADDRESS');
    }

    // ── Build PSBT ─────────────────────────────────────────────────────────
    const psbt = new bitcoin.Psbt({ network: LITECOIN });

    for (const utxo of selection.inputs) {
      psbt.addInput({
        hash:     utxo.txid,
        index:    utxo.vout,
        // ── RBF: mandatory on every input (BIP 125 opt-in) ──────────────
        sequence: RBF_SEQUENCE,
        witnessUtxo: {
          script: bitcoin.address.toOutputScript(utxo.address, LITECOIN),
          value:  utxo.valueSat,
        },
      });
    }

    // Output 0: recipient
    psbt.addOutput({ address: toAddress, value: amountSat });

    // Output 1: change (omitted when dust or isMax)
    if (changeAddr !== null) {
      psbt.addOutput({ address: changeAddr.address, value: selection.changeSat });
    }

    return {
      psbt,
      inputs:     selection.inputs,
      changeAddr,
      feeSat:     selection.feeSat,
      changeSat:  selection.changeSat,
      amountSat,
      vsize:      selection.vsize,
      dustFolded: selection.dustFolded,
    };
  }

  // ── signAndFinalize ───────────────────────────────────────────────────────

  /**
   * Signs every input in `built.psbt` using keys derived from the mnemonic,
   * finalizes witness data, and extracts the serialized transaction.
   *
   * Signing is delegated to WalletService which owns the key material.
   * The PSBT is mutated in place — do not reuse `built` after this call.
   *
   * Throws:
   *   WALLET_LOCKED — mnemonic has been wiped; user must unlock first
   */
  signAndFinalize(built: BuiltTransaction): SignedTx {
    // WalletService.signAndFinalize signs, finalizes, and returns hex.
    // The PSBT is now in finalized state so extractTransaction is safe.
    const hex  = this.wallet.signAndFinalize(built.psbt, built.inputs);
    const txid = built.psbt.extractTransaction().getId();

    // If change was used, advance the wallet's internal change index so the
    // next transaction doesn't reuse the same address.
    if (built.changeAddr !== null) {
      this.wallet.advanceChangeIndex();
    }

    return {
      hex,
      txid,
      feeSat:    built.feeSat,
      vsize:     built.vsize,
      amountSat: built.amountSat,
    };
  }

  // ── RBF replacement helpers ───────────────────────────────────────────────

  /**
   * Calculates the minimum replacement fee required by BIP 125 rule #3:
   * the new fee must be ≥ originalFeeSat + (newVsize * minRelayFeeRate).
   * minRelayFeeRate for LTC is conventionally 1 sat/vB.
   */
  minimumReplacementFee(originalFeeSat: number, newVsize: number): number {
    const MIN_RELAY_RATE = 1; // sat/vB
    return originalFeeSat + Math.ceil(newVsize * MIN_RELAY_RATE);
  }

  /**
   * Builds a cancel-RBF (self-sweep) replacement transaction.
   * Uses the same UTXOs as the original TX, single change output to an
   * internal address, fee = max(multiplier × original, BIP125 minimum).
   *
   * This is the engine behind the "Cancel" button.
   */
  buildCancelTx(params: {
    originalTxid:    string;
    originalFeeSat:  number;
    utxos:           ReadonlyArray<Utxo>;
    feeMultiplier:   2 | 3;
    feeRateSatPerVb: number;
  }): BuiltTransaction {
    if (this.wallet.state().status !== 'ready') {
      throw new Error('WALLET_NOT_READY');
    }

    const { utxos, originalFeeSat, feeMultiplier, feeRateSatPerVb } = params;

    if (utxos.length === 0) throw new Error('NO_UTXOS_FOR_CANCEL');

    const totalIn   = utxos.reduce((s, u) => s + u.valueSat, 0);
    const vsize     = estimateVsize(utxos.length, 1);

    // Fee must satisfy both the multiplier preference and BIP 125 rule #3
    const bip125Min    = this.minimumReplacementFee(originalFeeSat, vsize);
    const multiplierFee = Math.ceil(estimateFee(utxos.length, 1, feeRateSatPerVb) * feeMultiplier);
    const feeSat       = Math.max(bip125Min, multiplierFee);

    const sweepAmt = totalIn - feeSat;
    if (sweepAmt <= 0) throw new Error('FEE_EXCEEDS_INPUT_VALUE');

    const changeAddr = this.wallet.changeAddress();
    if (!changeAddr) throw new Error('NO_CHANGE_ADDRESS');

    const psbt = new bitcoin.Psbt({ network: LITECOIN });

    for (const utxo of utxos) {
      psbt.addInput({
        hash:     utxo.txid,
        index:    utxo.vout,
        sequence: RBF_SEQUENCE,
        witnessUtxo: {
          script: bitcoin.address.toOutputScript(utxo.address, LITECOIN),
          value:  utxo.valueSat,
        },
      });
    }

    psbt.addOutput({ address: changeAddr.address, value: sweepAmt });

    return {
      psbt,
      inputs:     utxos,
      changeAddr,
      feeSat,
      changeSat:  0,
      amountSat:  sweepAmt,
      vsize,
      dustFolded: false,
    };
  }
}
