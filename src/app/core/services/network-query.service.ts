import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { injectQuery, injectQueryClient }                           from '@tanstack/angular-query-experimental';

import { TauriBridgeService }   from './tauri-bridge.service';
import { WalletService }        from './wallet.service';
import {
  parseEsploraUtxos,
  extractEsploraPendingTxs,
  mergeUtxos,
} from '../utils/tx-parser.util';
import { DEFAULT_FEE_RATES }    from '../models/blockbook.models';
import type { FeeRates, NetworkSyncState } from '../models/blockbook.models';
import type { DerivedAddress, Utxo, PendingTx } from '../models/wallet.models';

// ─── Polling intervals ────────────────────────────────────────────────────────

const UTXO_STALE_MS     =  30_000;   // 30 s
const UTXO_REFETCH_MS   =  60_000;   // 1 min
const MEMPOOL_STALE_MS  =   5_000;   // 5 s
const MEMPOOL_ACTIVE_MS =  15_000;   // 15 s — when pending TXs exist
const MEMPOOL_IDLE_MS   = 120_000;   // 2 min — no pending TXs
const FEE_STALE_MS      = 300_000;   // 5 min
const FEE_REFETCH_MS    = 450_000;   // 7.5 min (~3 LTC blocks)
const QUERY_RETRY       = 2;

// Active-window scan: only addresses up to current index + gap.
// Fresh wallet = 6 ext + 6 chg = 12 requests/cycle.
const SCAN_GAP    = 5;
const BATCH_SIZE  = 3;
const BATCH_DELAY = 400;  // ms between waves

async function batchedMap<T>(
  items: DerivedAddress[],
  fn:    (item: DerivedAddress) => Promise<T>,
): Promise<Array<{ addr: DerivedAddress; value: T } | null>> {
  const out: Array<{ addr: DerivedAddress; value: T } | null> = [];
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    const wave    = items.slice(i, i + BATCH_SIZE);
    const settled = await Promise.allSettled(wave.map(fn));
    settled.forEach((r, j) => {
      out.push(r.status === 'fulfilled' ? { addr: wave[j], value: r.value } : null);
    });
    if (i + BATCH_SIZE < items.length) {
      await new Promise<void>(res => setTimeout(res, BATCH_DELAY));
    }
  }
  return out;
}

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable({ providedIn: 'root' })
export class NetworkQueryService {

  private readonly bridge       = inject(TauriBridgeService);
  private readonly wallet       = inject(WalletService);
  private readonly _queryClient = injectQueryClient();

  // ── Sync state surface ────────────────────────────────────────────────────
  readonly syncState = signal<NetworkSyncState>({
    utxoStatus:     'idle',
    mempoolStatus:  'idle',
    feeStatus:      'idle',
    lastSyncedAt:   null,
    activeEndpoint: '',
  });

  private readonly _xpub       = computed(() => this.wallet.activeAccount()?.xpub ?? '');
  private readonly _hasPending = computed(() => this.wallet.pendingTxs().length > 0);

  // ── Query 1: UTXO sync ────────────────────────────────────────────────────

  readonly utxoQuery = injectQuery(() => ({
    queryKey:        ['utxos', this._xpub()] as const,
    queryFn:         () => this._fetchAllUtxos(),
    enabled:         this._xpub() !== '',
    staleTime:       UTXO_STALE_MS,
    gcTime:          UTXO_REFETCH_MS * 3,
    refetchInterval: UTXO_REFETCH_MS,
    retry:           QUERY_RETRY,
    retryDelay:      (n: number) => Math.min(1_000 * 2 ** n, 30_000),
  }));

  // ── Query 2: Mempool polling ──────────────────────────────────────────────

  readonly mempoolQuery = injectQuery(() => ({
    queryKey:        ['mempool', this._xpub()] as const,
    queryFn:         () => this._fetchMempoolTxs(),
    enabled:         this._xpub() !== '',
    staleTime:       MEMPOOL_STALE_MS,
    gcTime:          MEMPOOL_ACTIVE_MS * 10,
    refetchInterval: this._hasPending() ? MEMPOOL_ACTIVE_MS : MEMPOOL_IDLE_MS,
    retry:           QUERY_RETRY,
    retryDelay:      (n: number) => Math.min(2_000 * 2 ** n, 30_000),
  }));

  // ── Query 3: Fee rates (Esplora returns sat/vB natively) ──────────────────

  readonly feeQuery = injectQuery(() => ({
    queryKey:        ['feeRates'] as const,
    queryFn:         () => this.bridge.esploraGetFees(),
    staleTime:       FEE_STALE_MS,
    gcTime:          FEE_REFETCH_MS * 2,
    refetchInterval: FEE_REFETCH_MS,
    retry:           QUERY_RETRY,
  }));

  // ── Derived signals for UI ────────────────────────────────────────────────

  readonly feeRates = computed<FeeRates>(
    () => this.feeQuery.data() ?? DEFAULT_FEE_RATES
  );

  readonly isInitialLoading = computed(
    () => this.utxoQuery.isLoading() || this.mempoolQuery.isLoading()
  );

  readonly hasError = computed(
    () => this.utxoQuery.isError() || this.mempoolQuery.isError() || this.feeQuery.isError()
  );

  // ── Effects: wire results into WalletService ──────────────────────────────

  constructor() {
    effect(() => {
      const utxos  = this.utxoQuery.data();
      const status = this.utxoQuery.status();
      untracked(() => {
        this.syncState.update(s => ({
          ...s,
          utxoStatus:     status === 'success' ? 'ok'
                        : status === 'pending' ? 'syncing'
                        :                        'error',
          lastSyncedAt:   status === 'success' ? Date.now() : s.lastSyncedAt,
          activeEndpoint: this.bridge.activeEndpoint,
        }));
        if (utxos != null) this.wallet.setUtxos(utxos);
      });
    });

    effect(() => {
      const txs    = this.mempoolQuery.data();
      const status = this.mempoolQuery.status();
      untracked(() => {
        this.syncState.update(s => ({
          ...s,
          mempoolStatus: status === 'success' ? 'ok'
                       : status === 'pending' ? 'syncing'
                       :                        'error',
        }));
        if (txs != null) this.wallet.upsertPendingTxs(txs);
      });
    });

    effect(() => {
      const status = this.feeQuery.status();
      untracked(() => {
        this.syncState.update(s => ({
          ...s,
          feeStatus: status === 'success' ? 'ok'
                   : status === 'pending' ? 'syncing'
                   :                        'error',
        }));
      });
    });
  }

  // ── Query functions ───────────────────────────────────────────────────────

  // Addresses from index 0 up to currentIndex + SCAN_GAP — not the full lookahead.
  private _scanWindow(): DerivedAddress[] {
    const account = this.wallet.activeAccount();
    if (!account) return [];
    const extEnd = Math.min(account.currentExternalIndex + SCAN_GAP + 1, account.externalAddresses.length);
    const chgEnd = Math.min(account.currentChangeIndex  + SCAN_GAP + 1, account.changeAddresses.length);
    return [
      ...account.externalAddresses.slice(0, extEnd),
      ...account.changeAddresses.slice(0, chgEnd),
    ];
  }

  private async _fetchAllUtxos(): Promise<Utxo[]> {
    const addrs = this._scanWindow();

    const results = await batchedMap(addrs, addr =>
      this.bridge.esploraGetUtxos(addr.address),
    );

    const batches: Utxo[][] = [];
    for (const r of results) {
      if (!r || r.value.length === 0) continue;
      batches.push(parseEsploraUtxos(r.value, r.addr));

      // Expand lookahead when UTXOs appear within 3 of the scan edge
      const account = this.wallet.activeAccount();
      if (!account) continue;
      const chain = r.addr.isChange ? 'change' : 'external';
      const edge  = r.addr.isChange
        ? account.changeAddresses.length - 1
        : account.externalAddresses.length - 1;
      if (r.addr.index >= edge - 3) {
        untracked(() => this.wallet.expandLookahead(chain, r.addr.index));
      }
    }

    return mergeUtxos(batches);
  }

  private async _fetchMempoolTxs(): Promise<PendingTx[]> {
    const addrs      = this._scanWindow();
    const ownAddrSet = new Set(this.wallet.addressMap().keys());

    // Esplora /txs/mempool returns ONLY unconfirmed txs — no client-side filter needed
    const results = await batchedMap(addrs, addr =>
      this.bridge.esploraGetMempoolTxs(addr.address),
    );

    const allTxs = results
      .filter((r): r is NonNullable<typeof r> => r !== null)
      .flatMap(r => r.value);

    return extractEsploraPendingTxs(allTxs, ownAddrSet);
  }

  // ── Manual invalidation ───────────────────────────────────────────────────

  invalidateAll(): Promise<void> {
    return Promise.all([
      this._queryClient.invalidateQueries({ queryKey: ['utxos']    }),
      this._queryClient.invalidateQueries({ queryKey: ['mempool']  }),
      this._queryClient.invalidateQueries({ queryKey: ['feeRates'] }),
    ]).then(() => void 0);
  }

  invalidateUtxos(): Promise<void> {
    return this._queryClient.invalidateQueries({ queryKey: ['utxos', this._xpub()] });
  }

  invalidateMempool(): Promise<void> {
    return this._queryClient.invalidateQueries({ queryKey: ['mempool', this._xpub()] });
  }
}
