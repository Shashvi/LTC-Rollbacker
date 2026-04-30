import { Injectable, signal } from '@angular/core';
import { invoke }             from '@tauri-apps/api/core';

import {
  LTC_BLOCKBOOK_ENDPOINTS,
  LTC_ELECTRUM_BROADCAST,
  FEE_BLOCKS_FAST,
  FEE_BLOCKS_MEDIUM,
  FEE_BLOCKS_SLOW,
} from '../constants/network.const';
import type {
  BlockbookAddressDetail,
  BlockbookFeeEstimate,
  BlockbookTx,
  BlockbookUtxo,
  BlockbookXpubUtxo,
  FeeRates,
} from '../models/blockbook.models';
import { DEFAULT_FEE_RATES } from '../models/blockbook.models';
import { SATS_PER_LTC } from '../constants/network.const';

// ─── TauriBridgeService ────────────────────────────────────────────────────────
// All network I/O goes through Rust `blockbook_get` / `broadcast_tx` commands.
// This eliminates CORS and keeps secrets off the renderer process entirely.

@Injectable({ providedIn: 'root' })
export class TauriBridgeService {

  // Endpoint rotation — tries primary, falls back to secondary on failure
  private readonly _endpointIndex = signal(0);

  get activeEndpoint(): string {
    return LTC_BLOCKBOOK_ENDPOINTS[this._endpointIndex()];
  }

  // ── Core transport ────────────────────────────────────────────────────────

  private async _get<T>(path: string): Promise<T> {
    const url = `${this.activeEndpoint}${path}`;
    try {
      const raw = await invoke<string>('blockbook_get', { url });
      return JSON.parse(raw) as T;
    } catch (err) {
      // Rotate endpoint on any transport failure and surface the error
      this._endpointIndex.update(i =>
        (i + 1) % LTC_BLOCKBOOK_ENDPOINTS.length
      );
      throw err;
    }
  }

  // ── Blockbook REST endpoints ───────────────────────────────────────────────

  async getUtxos(address: string): Promise<BlockbookUtxo[]> {
    return this._get<BlockbookUtxo[]>(`/api/v2/utxo/${address}`);
  }

  // Fetches UTXOs for all addresses under an xpub in a single request.
  // Blockbook returns each UTXO with an `address` field for lookup.
  async getXpubUtxos(xpub: string): Promise<BlockbookXpubUtxo[]> {
    return this._get<BlockbookXpubUtxo[]>(`/api/v2/utxo/${xpub}`);
  }

  // Fetches recent transactions for all addresses under an xpub in a single request.
  async getXpubTransactions(xpub: string, pageSize = 50): Promise<BlockbookAddressDetail> {
    return this._get<BlockbookAddressDetail>(
      `/api/v2/xpub/${xpub}?details=txs&pageSize=${pageSize}`,
    );
  }

  /**
   * Returns the last `pageSize` transactions for an address.
   * Filter for mempool (confirmations === 0) happens in the parser layer.
   */
  async getAddressTransactions(
    address: string,
    pageSize = 10,
  ): Promise<BlockbookAddressDetail> {
    return this._get<BlockbookAddressDetail>(
      `/api/v2/address/${address}?details=txs&pageSize=${pageSize}`,
    );
  }

  async getTx(txid: string): Promise<BlockbookTx> {
    return this._get<BlockbookTx>(`/api/v2/tx/${txid}`);
  }

  async getFeeEstimate(blocks: number): Promise<BlockbookFeeEstimate> {
    return this._get<BlockbookFeeEstimate>(`/api/v2/estimatefee/${blocks}`);
  }

  /**
   * Fetches fast / medium / slow fee estimates in one round of 3 parallel calls.
   * Blockbook returns LTC/kB; we normalise to sat/vB.
   */
  async getAllFeeRates(): Promise<FeeRates> {
    const [fast, medium, slow] = await Promise.all([
      this.getFeeEstimate(FEE_BLOCKS_FAST),
      this.getFeeEstimate(FEE_BLOCKS_MEDIUM),
      this.getFeeEstimate(FEE_BLOCKS_SLOW),
    ]);

    const toSatPerVb = (r: BlockbookFeeEstimate): number => {
      const val = parseFloat(r.result);
      if (!isFinite(val) || val <= 0) return 0;
      // LTC/kB → sat/vB: multiply by SATS_PER_LTC then divide by 1000 (bytes/kB)
      return Math.max(1, Math.ceil((val * SATS_PER_LTC) / 1000));
    };

    return {
      fastSatPerVb:   toSatPerVb(fast)   || DEFAULT_FEE_RATES.fastSatPerVb,
      mediumSatPerVb: toSatPerVb(medium) || DEFAULT_FEE_RATES.mediumSatPerVb,
      slowSatPerVb:   toSatPerVb(slow)   || DEFAULT_FEE_RATES.slowSatPerVb,
    };
  }

  // ── Broadcast (Electrum JSON-RPC) ─────────────────────────────────────────

  async broadcastTx(hex: string): Promise<string> {
    const raw  = await invoke<string>('broadcast_tx', {
      hex,
      endpoint: LTC_ELECTRUM_BROADCAST,
    });
    const resp = JSON.parse(raw) as { result?: string; error?: { message: string } };
    if (resp.error) throw new Error(`BROADCAST_FAILED: ${resp.error.message}`);
    return resp.result!;
  }
}
