import { Injectable, signal } from '@angular/core';
import { invoke }             from '@tauri-apps/api/core';

import {
  LTC_BLOCKBOOK_ENDPOINTS,
  LTC_ESPLORA_ENDPOINTS,
  LTC_ELECTRUM_BROADCAST,
  FEE_BLOCKS_FAST,
  FEE_BLOCKS_MEDIUM,
  FEE_BLOCKS_SLOW,
  SATS_PER_LTC,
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
import type { EsploraFees, EsploraTx, EsploraUtxo } from '../models/esplora.models';

// ─── TauriBridgeService ────────────────────────────────────────────────────────
// All network I/O goes through Rust `blockbook_get` / `broadcast_tx` commands.
// This eliminates CORS and keeps secrets off the renderer process entirely.

@Injectable({ providedIn: 'root' })
export class TauriBridgeService {

  // ── Blockbook transport (kept for tx lookup / future use) ─────────────────
  private readonly _bbIndex = signal(0);

  get activeEndpoint(): string {
    return LTC_ESPLORA_ENDPOINTS[this._esploraIndex()];
  }

  private async _bbGet<T>(path: string): Promise<T> {
    const url = `${LTC_BLOCKBOOK_ENDPOINTS[this._bbIndex()]}${path}`;
    try {
      const raw = await invoke<string>('blockbook_get', { url });
      return JSON.parse(raw) as T;
    } catch (err) {
      this._bbIndex.update(i => (i + 1) % LTC_BLOCKBOOK_ENDPOINTS.length);
      throw err;
    }
  }

  // ── Esplora transport (active polling) ────────────────────────────────────
  private readonly _esploraIndex = signal(0);

  private async _esploraGet<T>(path: string): Promise<T> {
    const url = `${LTC_ESPLORA_ENDPOINTS[this._esploraIndex()]}${path}`;
    try {
      const raw = await invoke<string>('blockbook_get', { url });
      return JSON.parse(raw) as T;
    } catch (err) {
      this._esploraIndex.update(i => (i + 1) % LTC_ESPLORA_ENDPOINTS.length);
      throw err;
    }
  }

  // ── Esplora endpoints (litecoinspace.org) ─────────────────────────────────

  // Returns unspent outputs for one address.
  async esploraGetUtxos(address: string): Promise<EsploraUtxo[]> {
    return this._esploraGet<EsploraUtxo[]>(`/api/address/${address}/utxo`);
  }

  // Returns only mempool (unconfirmed) transactions for one address.
  // No client-side filtering needed — the endpoint is mempool-only.
  async esploraGetMempoolTxs(address: string): Promise<EsploraTx[]> {
    return this._esploraGet<EsploraTx[]>(`/api/address/${address}/txs/mempool`);
  }

  // Returns recommended fees in sat/vB — no unit conversion needed.
  async esploraGetFees(): Promise<FeeRates> {
    const f = await this._esploraGet<EsploraFees>('/api/v1/fees/recommended');
    return {
      fastSatPerVb:   Math.max(1, f.fastestFee)  || DEFAULT_FEE_RATES.fastSatPerVb,
      mediumSatPerVb: Math.max(1, f.halfHourFee) || DEFAULT_FEE_RATES.mediumSatPerVb,
      slowSatPerVb:   Math.max(1, f.hourFee)     || DEFAULT_FEE_RATES.slowSatPerVb,
    };
  }

  // ── Blockbook endpoints (kept for tx detail lookup) ───────────────────────

  async getUtxos(address: string): Promise<BlockbookUtxo[]> {
    return this._bbGet<BlockbookUtxo[]>(`/api/v2/utxo/${address}`);
  }

  async getXpubUtxos(xpub: string): Promise<BlockbookXpubUtxo[]> {
    return this._bbGet<BlockbookXpubUtxo[]>(`/api/v2/utxo/${xpub}`);
  }

  async getXpubTransactions(xpub: string, pageSize = 50): Promise<BlockbookAddressDetail> {
    return this._bbGet<BlockbookAddressDetail>(
      `/api/v2/xpub/${xpub}?details=txs&pageSize=${pageSize}`,
    );
  }

  async getAddressTransactions(address: string, pageSize = 10): Promise<BlockbookAddressDetail> {
    return this._bbGet<BlockbookAddressDetail>(
      `/api/v2/address/${address}?details=txs&pageSize=${pageSize}`,
    );
  }

  async getTx(txid: string): Promise<BlockbookTx> {
    return this._bbGet<BlockbookTx>(`/api/v2/tx/${txid}`);
  }

  async getFeeEstimate(blocks: number): Promise<BlockbookFeeEstimate> {
    return this._bbGet<BlockbookFeeEstimate>(`/api/v2/estimatefee/${blocks}`);
  }

  async getAllFeeRates(): Promise<FeeRates> {
    const [fast, medium, slow] = await Promise.all([
      this.getFeeEstimate(FEE_BLOCKS_FAST),
      this.getFeeEstimate(FEE_BLOCKS_MEDIUM),
      this.getFeeEstimate(FEE_BLOCKS_SLOW),
    ]);
    const toSatPerVb = (r: BlockbookFeeEstimate): number => {
      const val = parseFloat(r.result);
      if (!isFinite(val) || val <= 0) return 0;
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
