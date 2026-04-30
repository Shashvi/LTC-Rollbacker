import { Injectable, signal } from '@angular/core';
import { invoke }             from '@tauri-apps/api/core';

import { LTC_ESPLORA_ENDPOINTS } from '../constants/network.const';
import type { FeeRates }                        from '../models/blockbook.models';
import { DEFAULT_FEE_RATES }                    from '../models/blockbook.models';
import type { EsploraFees, EsploraTx, EsploraUtxo } from '../models/esplora.models';

// ─── TauriBridgeService ────────────────────────────────────────────────────────
// All network I/O routes through Rust `blockbook_get` / `broadcast_tx` commands.
// Esplora (litecoinspace.org) is the sole data source — no Blockbook dependency.

@Injectable({ providedIn: 'root' })
export class TauriBridgeService {

  private readonly _endpointIndex = signal(0);

  get activeEndpoint(): string {
    return LTC_ESPLORA_ENDPOINTS[this._endpointIndex()];
  }

  // ── Core transports ───────────────────────────────────────────────────────

  // Fetches a JSON resource and deserializes it.
  private async _get<T>(path: string): Promise<T> {
    const url = `${this.activeEndpoint}${path}`;
    try {
      const raw = await invoke<string>('blockbook_get', { url });
      return JSON.parse(raw) as T;
    } catch (err) {
      this._endpointIndex.update(i => (i + 1) % LTC_ESPLORA_ENDPOINTS.length);
      throw err;
    }
  }

  // Fetches a plain-text resource (e.g. raw transaction hex).
  private async _getRaw(path: string): Promise<string> {
    const url = `${this.activeEndpoint}${path}`;
    try {
      return await invoke<string>('blockbook_get', { url });
    } catch (err) {
      this._endpointIndex.update(i => (i + 1) % LTC_ESPLORA_ENDPOINTS.length);
      throw err;
    }
  }

  // ── UTXO & address endpoints ──────────────────────────────────────────────

  async esploraGetUtxos(address: string): Promise<EsploraUtxo[]> {
    return this._get<EsploraUtxo[]>(`/api/address/${address}/utxo`);
  }

  // Returns only unconfirmed transactions — no client-side filter needed.
  async esploraGetMempoolTxs(address: string): Promise<EsploraTx[]> {
    return this._get<EsploraTx[]>(`/api/address/${address}/txs/mempool`);
  }

  // ── Transaction endpoints ─────────────────────────────────────────────────

  // Full transaction with prevout data on every vin — needed for PSBT input reconstruction.
  async getTx(txid: string): Promise<EsploraTx> {
    return this._get<EsploraTx>(`/api/tx/${txid}`);
  }

  // Raw transaction hex — required when constructing non-segwit PSBT inputs.
  async getTxHex(txid: string): Promise<string> {
    return this._getRaw(`/api/tx/${txid}/hex`);
  }

  // ── Fee estimation ────────────────────────────────────────────────────────

  // Esplora returns sat/vB natively — no unit conversion required.
  async esploraGetFees(): Promise<FeeRates> {
    const f = await this._get<EsploraFees>('/api/v1/fees/recommended');
    return {
      fastSatPerVb:   Math.max(1, f.fastestFee)  || DEFAULT_FEE_RATES.fastSatPerVb,
      mediumSatPerVb: Math.max(1, f.halfHourFee) || DEFAULT_FEE_RATES.mediumSatPerVb,
      slowSatPerVb:   Math.max(1, f.hourFee)     || DEFAULT_FEE_RATES.slowSatPerVb,
    };
  }

  // ── Broadcast (Esplora POST /api/tx) ─────────────────────────────────────
  // Body is raw hex as text/plain. Returns txid as plain text on success.

  async broadcastTx(hex: string): Promise<string> {
    const url = `${this.activeEndpoint}/api/tx`;
    return invoke<string>('esplora_broadcast', { url, hex });
  }
}
