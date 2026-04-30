import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';

import { WalletService }           from '../../core/services/wallet.service';
import { NetworkQueryService }     from '../../core/services/network-query.service';
import { PendingTxListComponent }  from './pending-tx-list.component';
import { CancelDialogComponent }   from './cancel-dialog.component';
import { SendTransactionComponent } from './send-transaction.component';
import type { PendingTx }          from '../../core/models/wallet.models';
import type { SyncStatus }         from '../../core/models/blockbook.models';
import { SATS_PER_LTC }            from '../../core/constants/network.const';

// ─── Formatting (pure, module-level) ─────────────────────────────────────────

function formatLtc(sats: number): string {
  return (sats / SATS_PER_LTC).toFixed(8);
}

function formatSatCompact(sats: number): string {
  if (sats >= 1_000_000) return `${(sats / 1_000_000).toFixed(2)}M`;
  if (sats >= 1_000)     return `${(sats / 1_000).toFixed(1)}k`;
  return `${sats}`;
}

function truncateAddr(addr: string): string {
  if (addr.length <= 20) return addr;
  return `${addr.slice(0, 12)}···${addr.slice(-8)}`;
}

// ─── Component ────────────────────────────────────────────────────────────────

@Component({
  selector: 'app-wallet-dashboard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PendingTxListComponent, CancelDialogComponent, SendTransactionComponent],
  template: `
    <div class="h-screen flex flex-col bg-terminal-bg overflow-hidden select-none">

      <!-- ── Title bar (Tauri frameless drag region) ───────────────────────── -->
      <header
        class="flex items-center justify-between px-5 py-3 border-b border-terminal-border
               glass-panel shrink-0"
        data-tauri-drag-region>

        <!-- Brand -->
        <div class="flex items-center gap-3" data-tauri-drag-region>
          <span class="font-mono font-bold text-neon-green text-neon-glow-green tracking-widest">
            LTC<span class="text-terminal-ghost">//</span>ROLLBACKER
          </span>
          <span class="font-mono text-xs text-terminal-ghost">v0.1.0</span>
        </div>

        <!-- Sync status bar -->
        <div class="flex items-center gap-5 text-xs font-mono">
          <div class="flex items-center gap-1.5">
            <span class="w-1.5 h-1.5 rounded-full shrink-0"
                  [class]="dotColor(syncState().utxoStatus)"></span>
            <span [class]="labelColor(syncState().utxoStatus)">UTXO</span>
          </div>
          <div class="flex items-center gap-1.5">
            <span class="w-1.5 h-1.5 rounded-full shrink-0"
                  [class]="dotColor(syncState().mempoolStatus)"></span>
            <span [class]="labelColor(syncState().mempoolStatus)">MEMPOOL</span>
          </div>
          <div class="flex items-center gap-1.5">
            <span class="w-1.5 h-1.5 rounded-full shrink-0"
                  [class]="dotColor(syncState().feeStatus)"></span>
            <span [class]="labelColor(syncState().feeStatus)">FEE</span>
          </div>

          <span class="text-terminal-ghost opacity-50 text-xs hidden sm:block">
            {{ syncState().activeEndpoint }}
          </span>

          <!-- Fee rate ticker -->
          @if (feeRates(); as f) {
            <div class="flex items-center gap-1 border border-terminal-border
                        px-2 py-0.5 rounded-sm">
              <span class="text-neon-green">{{ f.fastSatPerVb }}</span>
              <span class="text-terminal-ghost">/</span>
              <span class="text-neon-amber">{{ f.mediumSatPerVb }}</span>
              <span class="text-terminal-ghost">/</span>
              <span class="text-terminal-ghost">{{ f.slowSatPerVb }}</span>
              <span class="text-terminal-ghost ml-1">sat/vB</span>
            </div>
          }
        </div>

        <!-- Window controls -->
        <div class="flex items-center gap-2" style="-webkit-app-region: no-drag">
          <button
            class="w-3 h-3 rounded-full bg-terminal-muted hover:bg-neon-amber
                   transition-colors duration-100"
            title="Minimize">
          </button>
          <button
            class="w-3 h-3 rounded-full bg-terminal-muted hover:bg-neon-red
                   transition-colors duration-100"
            title="Close">
          </button>
        </div>
      </header>

      @if (needsInit()) {
        <!-- ── Initialization panel ────────────────────────────────────────── -->
        <div class="flex-1 overflow-y-auto flex items-center justify-center p-8">
          <div class="w-full max-w-xl space-y-6">

            <!-- Header -->
            <div class="glass-panel border border-zinc-800 p-6 text-center">
              <div class="font-mono text-neon-amber text-sm tracking-widest uppercase mb-2">
                > WALLET NOT INITIALISED
              </div>
              <div class="font-mono text-xs text-terminal-ghost">
                Restore an existing 24-word BIP39 mnemonic or generate a new seed.
              </div>
            </div>

            <!-- Restore panel -->
            <div class="glass-panel border border-zinc-800 p-6 space-y-4">
              <div class="font-mono text-xs text-terminal-ghost tracking-widest uppercase">
                RESTORE EXISTING WALLET
              </div>
              <textarea
                class="w-full h-28 bg-zinc-950 border border-zinc-700 rounded-sm px-3 py-2
                       font-mono text-sm text-neon-cyan placeholder-terminal-ghost
                       resize-none outline-none
                       focus:border-neon-cyan focus:shadow-[0_0_8px_rgba(0,255,255,0.15)]
                       transition-all duration-200"
                placeholder="Enter 24-word mnemonic phrase separated by spaces..."
                [value]="pastedMnemonic()"
                (input)="pastedMnemonic.set($any($event.target).value)">
              </textarea>
              @if (restoreError()) {
                <div class="font-mono text-xs text-neon-red">
                  ERR: {{ restoreError() }}
                </div>
              }
              <button
                class="btn-primary w-full flex items-center justify-center gap-2 font-mono text-sm"
                [disabled]="initBusy()"
                [class.opacity-40]="initBusy()"
                (click)="onRestore()">
                <span>&#9654;</span>
                <span>RESTORE WALLET</span>
              </button>
            </div>

            <!-- Divider -->
            <div class="flex items-center gap-4">
              <div class="flex-1 border-t border-zinc-700"></div>
              <span class="font-mono text-xs text-terminal-ghost tracking-widest">OR</span>
              <div class="flex-1 border-t border-zinc-700"></div>
            </div>

            <!-- Generate panel -->
            <div class="glass-panel border border-zinc-800 p-6 space-y-4">
              <div class="font-mono text-xs text-terminal-ghost tracking-widest uppercase">
                GENERATE NEW SEED
              </div>

              @if (!generatedMnemonic()) {
                <button
                  class="btn-ghost w-full flex items-center justify-center gap-2 font-mono text-sm
                         border-neon-amber text-neon-amber hover:bg-neon-amber/10"
                  [disabled]="initBusy()"
                  (click)="onGenerate()">
                  <span>&#10023;</span>
                  <span>GENERATE NEW SEED</span>
                </button>
              } @else {
                <!-- Generated words display -->
                <div class="bg-zinc-950 border border-neon-amber/40 rounded-sm p-4 space-y-3">
                  <div class="font-mono text-xs text-neon-amber tracking-widest uppercase flex items-center gap-2">
                    <span>&#9888;</span>
                    <span>WRITE THESE WORDS DOWN — THIS IS YOUR ONLY CHANCE</span>
                  </div>
                  <div class="grid grid-cols-3 gap-x-4 gap-y-1.5 select-text">
                    @for (word of generatedWords(); track $index) {
                      <div class="font-mono text-xs">
                        <span class="text-terminal-ghost w-6 inline-block text-right mr-2">{{ $index + 1 }}.</span>
                        <span class="text-neon-green">{{ word }}</span>
                      </div>
                    }
                  </div>
                </div>

                @if (restoreError()) {
                  <div class="font-mono text-xs text-neon-red">
                    ERR: {{ restoreError() }}
                  </div>
                }

                <button
                  class="btn-primary w-full flex items-center justify-center gap-2 font-mono text-sm"
                  [disabled]="initBusy()"
                  [class.opacity-40]="initBusy()"
                  (click)="onConfirmGenerated()">
                  <span>&#10003;</span>
                  <span>CONFIRM &amp; INITIALIZE</span>
                </button>
              }
            </div>

            <!-- Loading state -->
            @if (initBusy()) {
              <div class="glass-panel border border-zinc-800 p-4 text-center">
                <div class="flex items-center justify-center gap-3 font-mono text-sm text-neon-amber">
                  <svg class="animate-spin h-4 w-4" viewBox="0 0 24 24" fill="none">
                    <circle class="opacity-25" cx="12" cy="12" r="10"
                            stroke="currentColor" stroke-width="4"/>
                    <path class="opacity-75" fill="currentColor"
                          d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
                  </svg>
                  DERIVING HD KEYS···
                </div>
              </div>
            }

          </div>
        </div>

      } @else {
        <!-- ── Main layout ─────────────────────────────────────────────────── -->
        <div class="flex-1 overflow-hidden flex gap-0">

          <!-- Left sidebar: balance + actions -->
          <aside class="w-72 shrink-0 flex flex-col border-r border-terminal-border overflow-y-auto">

            <!-- Balance panel -->
            <div class="p-5 border-b border-terminal-border">
              <div class="font-mono text-xs text-terminal-ghost tracking-widest uppercase mb-3">
                WALLET BALANCE
              </div>

              <!-- Confirmed balance -->
              <div class="mb-4">
                <div class="font-mono text-xs text-terminal-ghost mb-1">CONFIRMED</div>
                <div class="font-mono text-2xl leading-none">
                  <span class="text-neon-green text-neon-glow-green">
                    {{ ltc(walletService.balance()) }}
                  </span>
                  <span class="text-terminal-ghost text-base ml-1">LTC</span>
                </div>
                <div class="font-mono text-xs text-terminal-ghost mt-1">
                  {{ walletService.balance().toLocaleString() }} sat
                </div>
              </div>

              <!-- Unconfirmed balance (if any) -->
              @if (unconfirmedBalance() !== 0) {
                <div class="border-t border-terminal-border pt-3">
                  <div class="font-mono text-xs text-terminal-ghost mb-1">UNCONFIRMED</div>
                  <div class="font-mono text-base">
                    <span class="text-neon-amber">
                      {{ unconfirmedBalance() > 0 ? '+' : '' }}{{ ltcCompact(unconfirmedBalance()) }}
                    </span>
                    <span class="text-terminal-ghost text-xs ml-1">sat</span>
                  </div>
                </div>
              }
            </div>

            <!-- Receive address -->
            @if (walletService.receiveAddress(); as addr) {
              <div class="p-5 border-b border-terminal-border">
                <div class="font-mono text-xs text-terminal-ghost tracking-widest uppercase mb-2">
                  RECEIVE
                </div>
                <div class="font-mono text-xs text-neon-cyan break-all leading-relaxed select-text"
                     [title]="addr.address">
                  {{ addr.address }}
                </div>
                <div class="font-mono text-xs text-terminal-ghost mt-1 opacity-50">
                  {{ addr.path }}
                </div>
              </div>
            }

            <!-- UTXO count -->
            <div class="p-5 border-b border-terminal-border">
              <div class="font-mono text-xs text-terminal-ghost tracking-widest uppercase mb-2">
                UTXO SET
              </div>
              <div class="flex items-baseline gap-2">
                <span class="font-mono text-xl text-neon-green">
                  {{ confirmedUtxoCount() }}
                </span>
                <span class="font-mono text-xs text-terminal-ghost">confirmed outputs</span>
              </div>
              @if (unconfirmedUtxoCount() > 0) {
                <div class="font-mono text-xs text-neon-amber mt-1">
                  + {{ unconfirmedUtxoCount() }} unconfirmed
                </div>
              }
            </div>

            <!-- Action buttons -->
            <div class="p-5 space-y-2 mt-auto">
              <button
                class="btn-primary w-full flex items-center justify-center gap-2"
                [disabled]="!isReady()"
                [class.opacity-40]="!isReady()"
                (click)="onSend()">
                <span>▶</span>
                <span>SEND TRANSACTION</span>
              </button>
              <button
                class="btn-ghost w-full flex items-center justify-center gap-2"
                [disabled]="!isReady()"
                [class.opacity-40]="!isReady()"
                (click)="onReceive()">
                <span>↓</span>
                <span>SHOW RECEIVE QR</span>
              </button>
            </div>

          </aside>

          <!-- Main content area -->
          <main class="flex-1 overflow-y-auto p-5 space-y-4">

            <!-- Not-ready overlay (loading/locked/error — not uninitialized) -->
            @if (!isReady() && !needsInit()) {
              <div class="glass-panel p-8 text-center space-y-3">
                <div class="font-mono text-neon-amber text-sm">
                  @switch (walletService.state().status) {
                    @case ('loading') {
                      <div class="flex items-center justify-center gap-3">
                        <svg class="animate-spin h-4 w-4 text-neon-amber" viewBox="0 0 24 24" fill="none">
                          <circle class="opacity-25" cx="12" cy="12" r="10"
                                  stroke="currentColor" stroke-width="4"/>
                          <path class="opacity-75" fill="currentColor"
                                d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
                        </svg>
                        DERIVING KEYS···
                      </div>
                    }
                    @case ('locked') {
                      > WALLET LOCKED — enter passphrase to unlock
                    }
                    @case ('error') {
                      <div class="text-neon-red">
                        ERR: {{ walletService.state().error }}
                      </div>
                    }
                  }
                </div>
              </div>
            }

            <!-- Mempool monitor (always rendered, shows empty state when clear) -->
            <app-pending-tx-list
              (cancelRequested)="openCancelDialog($event)" />

            <!-- Debug: confirmed UTXOs list (collapsed by default) -->
            @if (isReady() && confirmedUtxoCount() > 0) {
              <details class="glass-panel overflow-hidden group">
                <summary
                  class="flex items-center justify-between px-4 py-3 border-b border-terminal-border
                         cursor-pointer font-mono text-xs text-terminal-ghost hover:text-neon-green
                         transition-colors duration-100 list-none">
                  <span class="tracking-widest uppercase">
                    UTXO SET ({{ confirmedUtxoCount() }})
                  </span>
                  <span class="group-open:rotate-180 transition-transform duration-100">▾</span>
                </summary>

                <div class="divide-y divide-terminal-border max-h-64 overflow-y-auto">
                  @for (utxo of walletService.state().utxos; track utxo.txid + utxo.vout) {
                    <div class="grid grid-cols-[1fr_auto_auto] items-center gap-4
                                 px-4 py-2 font-mono text-xs hover:bg-terminal-muted
                                 transition-colors duration-100">
                      <span class="text-neon-cyan truncate" [title]="utxo.txid">
                        {{ utxo.txid.slice(0, 16) }}···
                      </span>
                      <span [class]="utxo.confirmed ? 'text-neon-green' : 'text-neon-amber'">
                        {{ ltcCompact(utxo.valueSat) }} sat
                      </span>
                      <span class="text-terminal-ghost">
                        {{ utxo.confirmed ? 'CONF' : 'UNCONF' }}
                      </span>
                    </div>
                  }
                </div>
              </details>
            }

          </main>
        </div>
      }

      <!-- ── Cancel dialog overlay ───────────────────────────────────────────── -->
      @if (activeCancelTx()) {
        <app-cancel-dialog
          [tx]="activeCancelTx()!"
          (confirmed)="onCancelComplete()"
          (dismissed)="closeCancelDialog()" />
      }

      <!-- ── Send transaction overlay ─────────────────────────────────────────── -->
      @if (isShowingSend()) {
        <app-send-transaction (close)="isShowingSend.set(false)" />
      }

    </div>
  `,
})
export class WalletDashboardComponent {

  readonly walletService = inject(WalletService);
  private readonly network   = inject(NetworkQueryService);

  // ── Active dialog state ───────────────────────────────────────────────────
  readonly activeCancelTx  = signal<PendingTx | null>(null);
  readonly isShowingSend   = signal(false);

  // ── Initialization state ──────────────────────────────────────────────────
  readonly pastedMnemonic    = signal('');
  readonly generatedMnemonic = signal<string | null>(null);
  readonly restoreError      = signal<string | null>(null);
  readonly initBusy          = signal(false);

  readonly generatedWords = computed(() =>
    this.generatedMnemonic()?.split(/\s+/).filter(Boolean) ?? []
  );

  readonly needsInit = computed(() =>
    this.walletService.state().status === 'uninitialized'
  );

  // ── Derived signals ───────────────────────────────────────────────────────

  readonly isReady = computed(() =>
    this.walletService.state().status === 'ready'
  );

  readonly syncState = computed(() => this.network.syncState());
  readonly feeRates  = computed(() => this.network.feeRates());

  readonly confirmedUtxoCount = computed(() =>
    this.walletService.state().utxos.filter(u => u.confirmed).length
  );

  readonly unconfirmedUtxoCount = computed(() =>
    this.walletService.state().utxos.filter(u => !u.confirmed).length
  );

  readonly unconfirmedBalance = computed(() =>
    this.walletService.state().utxos
      .filter(u => !u.confirmed)
      .reduce((s, u) => s + u.valueSat, 0)
  );

  // ── Template helpers ──────────────────────────────────────────────────────

  readonly ltc        = formatLtc;
  readonly ltcCompact = formatSatCompact;
  readonly truncAddr  = truncateAddr;

  dotColor(status: SyncStatus): string {
    switch (status) {
      case 'ok':      return 'bg-neon-green shadow-neon-green';
      case 'syncing': return 'bg-neon-amber shadow-neon-amber animate-pulse';
      case 'error':   return 'bg-neon-red shadow-neon-red animate-pulse';
      default:        return 'bg-terminal-ghost';
    }
  }

  labelColor(status: SyncStatus): string {
    switch (status) {
      case 'ok':      return 'text-neon-green';
      case 'syncing': return 'text-neon-amber';
      case 'error':   return 'text-neon-red';
      default:        return 'text-terminal-ghost';
    }
  }

  // ── Initialization handlers ────────────────────────────────────────────────

  async onRestore(): Promise<void> {
    const mnemonic = this.pastedMnemonic().trim().toLowerCase();
    if (!mnemonic) return;
    this.restoreError.set(null);
    this.initBusy.set(true);
    try {
      await this.walletService.initializeWallet(mnemonic);
    } catch (e) {
      this.restoreError.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.initBusy.set(false);
    }
  }

  onGenerate(): void {
    this.restoreError.set(null);
    this.generatedMnemonic.set(this.walletService.generateMnemonic(256));
  }

  async onConfirmGenerated(): Promise<void> {
    const mnemonic = this.generatedMnemonic();
    if (!mnemonic) return;
    this.restoreError.set(null);
    this.initBusy.set(true);
    try {
      await this.walletService.initializeWallet(mnemonic);
    } catch (e) {
      this.restoreError.set(e instanceof Error ? e.message : String(e));
    } finally {
      this.initBusy.set(false);
    }
  }

  // ── Event handlers ────────────────────────────────────────────────────────

  openCancelDialog(tx: PendingTx): void {
    this.activeCancelTx.set(tx);
  }

  closeCancelDialog(): void {
    this.activeCancelTx.set(null);
  }

  onCancelComplete(): void {
    this.activeCancelTx.set(null);
  }

  onSend(): void {
    this.isShowingSend.set(true);
  }

  onReceive(): void {
    // Phase 5: ReceiveComponent with QR — stub
    console.info('[LTC-ROLLBACKER] Receive flow not yet implemented (Phase 5)');
  }
}
