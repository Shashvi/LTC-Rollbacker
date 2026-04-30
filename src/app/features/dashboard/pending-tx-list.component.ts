import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  output,
} from '@angular/core';

import { WalletService }  from '../../core/services/wallet.service';
import type { PendingTx } from '../../core/models/wallet.models';
import { SATS_PER_LTC }  from '../../core/constants/network.const';

// ─── Formatting helpers (module-level pure functions) ─────────────────────────

function truncateTxid(txid: string): string {
  return `${txid.slice(0, 10)}···${txid.slice(-10)}`;
}

function formatLtc(sats: number): string {
  const abs = Math.abs(sats);
  return (abs / SATS_PER_LTC).toFixed(8);
}

function relativeTime(timestampMs: number): string {
  const diff = Math.floor((Date.now() - timestampMs) / 1000);
  if (diff < 60)   return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3600)}h ago`;
}

// ─── Component ────────────────────────────────────────────────────────────────

@Component({
  selector: 'app-pending-tx-list',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="glass-panel overflow-hidden">

      <!-- Panel header -->
      <div class="flex items-center justify-between px-4 py-3 border-b border-terminal-border">
        <div class="flex items-center gap-3">
          <span class="font-mono text-xs text-terminal-ghost tracking-widest uppercase">
            MEMPOOL MONITOR
          </span>
          @if (pendingCount() > 0) {
            <span class="badge-pending animate-pulse">
              {{ pendingCount() }} UNCONFIRMED
            </span>
          } @else {
            <span class="font-mono text-xs text-neon-green">CLEAR</span>
          }
        </div>
        <!-- Live indicator -->
        <div class="flex items-center gap-1.5">
          <span class="w-1.5 h-1.5 rounded-full bg-neon-green shadow-neon-green animate-pulse"></span>
          <span class="font-mono text-xs text-terminal-ghost">LIVE</span>
        </div>
      </div>

      <!-- Empty state -->
      @if (pendingCount() === 0) {
        <div class="flex flex-col items-center justify-center py-12 px-4 gap-3">
          <div class="font-mono text-terminal-ghost text-sm text-center">
            <span class="text-neon-green opacity-60">></span>
            &nbsp;NO UNCONFIRMED TRANSACTIONS
          </div>
          <div class="font-mono text-xs text-terminal-ghost opacity-50">
            All outputs confirmed on-chain.
          </div>
        </div>
      }

      <!-- TX rows -->
      @for (tx of pendingTxs(); track tx.txid) {
        <div
          class="border-b border-terminal-border last:border-b-0
                 hover:bg-terminal-muted transition-colors duration-100 px-4 py-3">

          <!-- Row top: txid + badges + timestamp -->
          <div class="flex items-center justify-between mb-3">
            <div class="flex items-center gap-2">
              <!-- TxID -->
              <span class="font-mono text-neon-cyan text-xs tracking-wider select-text"
                    [title]="tx.txid">
                {{ truncate(tx.txid) }}
              </span>
              <!-- RBF badge -->
              @if (tx.rbfEnabled) {
                <span class="badge-rbf">RBF</span>
              } @else {
                <span class="font-mono text-xs border border-terminal-muted
                             text-terminal-ghost px-1.5 py-0.5 rounded-sm">
                  FIXED
                </span>
              }
            </div>
            <span class="font-mono text-xs text-terminal-ghost">
              {{ timeAgo(tx.timestamp) }}
            </span>
          </div>

          <!-- Row bottom: amounts + cancel -->
          <div class="flex items-end justify-between gap-4">

            <!-- Amount column -->
            <div class="flex gap-6">
              <div class="flex flex-col gap-0.5">
                <span class="font-mono text-terminal-ghost text-xs uppercase tracking-wider">NET</span>
                <span class="font-mono text-sm"
                      [class]="tx.valueSat >= 0 ? 'text-neon-green' : 'text-neon-red'">
                  {{ tx.valueSat >= 0 ? '+' : '−' }}{{ ltc(tx.valueSat) }}
                  <span class="text-terminal-ghost text-xs">LTC</span>
                </span>
              </div>

              <div class="flex flex-col gap-0.5">
                <span class="font-mono text-terminal-ghost text-xs uppercase tracking-wider">FEE</span>
                <span class="font-mono text-sm text-neon-amber">
                  {{ tx.feeSat.toLocaleString() }}
                  <span class="text-terminal-ghost text-xs">sat</span>
                </span>
              </div>

              <div class="flex flex-col gap-0.5">
                <span class="font-mono text-terminal-ghost text-xs uppercase tracking-wider">INPUTS</span>
                <span class="font-mono text-sm text-terminal-ghost">
                  {{ tx.inputs.length }}
                </span>
              </div>
            </div>

            <!-- Cancel button -->
            <button
              class="btn-danger shrink-0 flex items-center gap-2"
              [disabled]="!tx.rbfEnabled"
              [class.opacity-30]="!tx.rbfEnabled"
              [class.cursor-not-allowed]="!tx.rbfEnabled"
              [title]="tx.rbfEnabled ? 'Execute RBF cancel (BIP-125)' : 'Transaction does not signal RBF'"
              (click)="tx.rbfEnabled && cancelRequested.emit(tx)">
              <span class="text-sm leading-none">⊗</span>
              <span>CANCEL / OVERWRITE</span>
            </button>

          </div>
        </div>
      }

    </section>
  `,
})
export class PendingTxListComponent {

  private readonly wallet = inject(WalletService);

  /** Emitted when user clicks the Cancel button on a specific TX */
  readonly cancelRequested = output<PendingTx>();

  readonly pendingTxs  = computed(() => this.wallet.pendingTxs());
  readonly pendingCount = computed(() => this.pendingTxs().length);

  // Template helpers bound as methods so the template stays clean
  readonly truncate = truncateTxid;
  readonly ltc      = formatLtc;
  readonly timeAgo  = relativeTime;
}
