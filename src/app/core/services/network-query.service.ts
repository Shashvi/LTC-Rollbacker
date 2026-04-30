import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { injectQuery, injectQueryClient }                           from '@tanstack/angular-query-experimental';

import { TauriBridgeService }   from './tauri-bridge.service';
import { WalletService }        from './wallet.service';
import { parseUtxos, extractPendingTxs, mergeUtxos } from '../utils/tx-parser.util';
import { DEFAULT_FEE_RATES }    from '../models/blockbook.models';
import type { FeeRates, NetworkSyncState } from '../models/blockbook.models';
import type { Utxo, PendingTx } from '../models/wallet.models';

// ─── Polling intervals ────────────────────────────────────────────────────────

const UTXO_STALE_MS     =  30_000;   // 30 s
const UTXO_REFETCH_MS   =  60_000;   // 1 min
const MEMPOOL_STALE_MS  =   5_000;   // 5 s
const MEMPOOL_ACTIVE_MS =  15_000;   // 15 s — when pending TXs exist
const MEMPOOL_IDLE_MS   = 120_000;   // 2 min — no pending TXs
const FEE_STALE_MS      = 300_000;   // 5 min
const FEE_REFETCH_MS    = 450_000;   // 7.5 min (~3 LTC blocks)
const QUERY_RETRY       = 2;
const BATCH_SIZE        = 5;         // concurrent address requests per wave
const BATCH_DELAY_MS    = 200;       // politeness gap between batched waves

// ─── Batching helper (polite to public nodes) ─────────────────────────────────

async function batchedMap<T>(
  items: string[],
  fn:    (item: string) => Promise<T>,
): Promise<PromiseSettledResult<T>[]> {
  const results: PromiseSettledResult<T>[] = [];
  for (let i = 0; i < items.length; i += BATCH_SIZE) {
    const wave = items.slice(i, i + BATCH_SIZE);
    results.push(...await Promise.allSettled(wave.map(fn)));
    if (i + BATCH_SIZE < items.length) {
      await new Promise<void>(r => setTimeout(r, BATCH_DELAY_MS));
    }
  }
  return results;
}

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable({ providedIn: 'root' })
export class NetworkQueryService {

  // All injections declared as field initializers — they run in injection context
  private readonly bridge       = inject(TauriBridgeService);
  private readonly wallet       = inject(WalletService);
  private readonly _queryClient = injectQueryClient();

  // ── Sync state surface (consumed by UI status bar) ────────────────────────
  readonly syncState = signal<NetworkSyncState>({
    utxoStatus:     'idle',
    mempoolStatus:  'idle',
    feeStatus:      'idle',
    lastSyncedAt:   null,
    activeEndpoint: '',
  });

  // ── Derived inputs for query keys ─────────────────────────────────────────

  // Stable key: xpub changes only on account switch, triggering a full re-sync.
  private readonly _xpub = computed(() => this.wallet.activeAccount()?.xpub ?? '');

  // True when pending TXs exist — drives the adaptive mempool poll rate.
  private readonly _hasPending = computed(() => this.wallet.pendingTxs().length > 0);

  // ── Query 1: UTXO sync ────────────────────────────────────────────────────
  // queryKey is the xpub so it re-fetches on account switch, not on every
  // lookahead expansion (which would thrash 40+ concurrent requests).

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
  // refetchInterval is reactive: when _hasPending() changes, the factory
  // function re-evaluates and TanStack Query reschedules the next poll.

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

  // ── Query 3: Network fee rates ────────────────────────────────────────────
  // Static key — no address dependency. Refreshes every ~3 LTC blocks.

  readonly feeQuery = injectQuery(() => ({
    queryKey:        ['feeRates'] as const,
    queryFn:         () => this.bridge.getAllFeeRates(),
    staleTime:       FEE_STALE_MS,
    gcTime:          FEE_REFETCH_MS * 2,
    refetchInterval: FEE_REFETCH_MS,
    retry:           QUERY_RETRY,
  }));

  // ── Derived signals for the UI layer ─────────────────────────────────────

  readonly feeRates = computed<FeeRates>(
    () => this.feeQuery.data() ?? DEFAULT_FEE_RATES
  );

  readonly isInitialLoading = computed(
    () => this.utxoQuery.isLoading() || this.mempoolQuery.isLoading()
  );

  readonly hasError = computed(
    () => this.utxoQuery.isError() || this.mempoolQuery.isError() || this.feeQuery.isError()
  );

  // ── Effects: wire query results back into WalletService signals ───────────
  // Effects are self-tracking via the injection context; no need to store refs.
  // untracked() isolates writes so effects cannot re-trigger themselves.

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
        // Smart upsert: promotes confirmed, preserves cancelled, appends new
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

  private async _fetchAllUtxos(): Promise<Utxo[]> {
    const addrMap   = this.wallet.addressMap();
    const addresses = [...addrMap.keys()];

    const results = await batchedMap(
      addresses,
      addr => this.bridge.getUtxos(addr),
    );

    const utxoBatches: Utxo[][] = [];

    results.forEach((result, idx) => {
      if (result.status !== 'fulfilled' || result.value.length === 0) return;
      const derived = addrMap.get(addresses[idx]);
      if (!derived) return;
      utxoBatches.push(parseUtxos(result.value, derived));

      // Trigger lookahead expansion when UTXOs appear near the current scan edge
      const account = this.wallet.activeAccount();
      if (!account) return;
      const chain     = derived.isChange ? 'change' : 'external';
      const edgeIndex = derived.isChange
        ? account.changeAddresses.length - 1
        : account.externalAddresses.length - 1;

      if (derived.index >= edgeIndex - 5) {
        untracked(() => this.wallet.expandLookahead(chain, derived.index));
      }
    });

    return mergeUtxos(utxoBatches);
  }

  private async _fetchMempoolTxs(): Promise<PendingTx[]> {
    const addrMap    = this.wallet.addressMap();
    const addresses  = [...addrMap.keys()];
    const ownAddrSet = new Set(addresses);

    // Fetch last 5 TXs per address — sufficient to capture pending spends/receives
    const results = await batchedMap(
      addresses,
      addr => this.bridge.getAddressTransactions(addr, 5),
    );

    const allTxs = results
      .filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof this.bridge.getAddressTransactions>>> =>
        r.status === 'fulfilled'
      )
      .flatMap(r => r.value.transactions ?? []);

    return extractPendingTxs(allTxs, ownAddrSet);
  }

  // ── Manual invalidation (e.g. after broadcast) ────────────────────────────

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
