import {
  ChangeDetectionStrategy,
  Component,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';

import { TxBuilderService }    from '../../core/services/tx-builder.service';
import { WalletService }       from '../../core/services/wallet.service';
import { NetworkQueryService } from '../../core/services/network-query.service';
import { TauriBridgeService }  from '../../core/services/tauri-bridge.service';
import type { BuiltTransaction } from '../../core/services/tx-builder.service';
import type { PendingTx, Utxo }  from '../../core/models/wallet.models';
import { SATS_PER_LTC, RBF_CANCEL_MULTIPLIER } from '../../core/constants/network.const';

// ─── Phase state machine ──────────────────────────────────────────────────────

type CancelPhase =
  | 'build_error'    // buildCancelTx() threw on mount
  | 'preview'        // showing fee diff, waiting for user confirmation
  | 'signing'        // WalletService.signAndFinalize() in progress
  | 'broadcasting'   // TauriBridge.broadcastTx() in flight
  | 'success'        // replacement txid confirmed by node
  | 'error';         // broadcast failed

// ─── Formatting ───────────────────────────────────────────────────────────────

function truncateTxid(txid: string): string {
  return `${txid.slice(0, 12)}···${txid.slice(-12)}`;
}

function fmtSat(n: number): string {
  return n.toLocaleString('en-US');
}

function fmtLtc(sats: number): string {
  return (sats / SATS_PER_LTC).toFixed(8);
}

function satPerVb(feeSat: number, vsize: number): number {
  return vsize > 0 ? Math.round(feeSat / vsize) : 0;
}

// ─── Component ────────────────────────────────────────────────────────────────

@Component({
  selector: 'app-cancel-dialog',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Host bindings animate the backdrop on creation
  host: {
    class: 'fixed inset-0 z-50 flex items-center justify-center p-4',
    style: 'background: rgba(0,0,0,0.88); backdrop-filter: blur(4px)',
  },
  template: `
    <!-- Dialog panel -->
    <div
      class="glass-panel w-full max-w-xl border border-neon-red relative
             shadow-neon-red animate-[fadeScaleIn_150ms_ease-out]">

      <!-- Title bar -->
      <div class="flex items-center justify-between px-5 py-4 border-b border-neon-red/40">
        <div class="flex items-center gap-3">
          <span class="text-neon-red font-mono font-bold tracking-widest text-neon-glow-red">
            ⚠ RBF CANCEL OPERATION
          </span>
          <span class="badge-rbf">BIP-125</span>
        </div>
        <button
          class="font-mono text-terminal-ghost hover:text-neon-red text-lg leading-none
                 transition-colors duration-100"
          (click)="dismissed.emit()">
          ✕
        </button>
      </div>

      <!-- Body -->
      <div class="px-5 py-4 space-y-4">

        <!-- Warning block -->
        <div class="border border-neon-amber/50 bg-neon-amber/5 p-3 font-mono text-xs
                    text-neon-amber space-y-1">
          <div class="font-bold tracking-widest mb-1">OPERATION: REPLACE-BY-FEE [BIP-125]</div>
          <div class="text-neon-amber/70">
            A replacement transaction spending the same UTXOs will be broadcast.
            Miners are incentivised to accept it. The original is NOT guaranteed
            to be evicted — result depends on mempool policy at each node.
          </div>
        </div>

        <!-- Fee comparison table -->
        @if (builtTx(); as built) {
          <div class="border border-terminal-border divide-y divide-terminal-border font-mono">

            <div class="grid grid-cols-2 px-4 py-2.5">
              <span class="text-terminal-ghost text-xs tracking-wider">TARGET TXID</span>
              <span class="text-neon-cyan text-xs text-right" [title]="tx().txid">
                {{ truncate(tx().txid) }}
              </span>
            </div>

            <div class="grid grid-cols-2 px-4 py-2.5">
              <span class="text-terminal-ghost text-xs tracking-wider">STRATEGY</span>
              <span class="text-neon-green text-xs text-right">
                SELF-SWEEP → INTERNAL ADDR
              </span>
            </div>

            <div class="grid grid-cols-2 px-4 py-2.5">
              <span class="text-terminal-ghost text-xs tracking-wider">ORIGINAL FEE</span>
              <span class="text-neon-amber text-xs text-right">
                {{ fmt(tx().feeSat) }} sat
              </span>
            </div>

            <div class="grid grid-cols-2 px-4 py-2.5 bg-neon-red/5">
              <span class="text-terminal-ghost text-xs tracking-wider">REPLACEMENT FEE</span>
              <span class="text-neon-red text-neon-glow-red text-xs text-right font-bold">
                {{ fmt(built.feeSat) }} sat
                <span class="text-terminal-ghost font-normal ml-1">
                  ({{ spv(built.feeSat, built.vsize) }} sat/vB)
                </span>
              </span>
            </div>

            <div class="grid grid-cols-2 px-4 py-2.5">
              <span class="text-terminal-ghost text-xs tracking-wider">FEE DELTA</span>
              <span class="text-neon-red text-xs text-right">
                +{{ fmt(built.feeSat - tx().feeSat) }} sat
              </span>
            </div>

            <div class="grid grid-cols-2 px-4 py-2.5">
              <span class="text-terminal-ghost text-xs tracking-wider">SWEEP AMOUNT</span>
              <span class="text-neon-green text-xs text-right">
                {{ ltc(built.amountSat) }} LTC
              </span>
            </div>

            <div class="grid grid-cols-2 px-4 py-2.5">
              <span class="text-terminal-ghost text-xs tracking-wider">TX VSIZE</span>
              <span class="text-terminal-ghost text-xs text-right">
                {{ built.vsize }} vB
              </span>
            </div>

          </div>
        }

        <!-- Build error -->
        @if (phase() === 'build_error') {
          <div class="border border-neon-red bg-neon-red/5 p-3 font-mono text-xs text-neon-red">
            ERR // {{ statusMsg() }}
          </div>
        }

        <!-- Execution status -->
        @if (phase() === 'signing' || phase() === 'broadcasting') {
          <div class="border border-neon-amber bg-neon-amber/5 p-3 font-mono text-xs
                      text-neon-amber flex items-center gap-3">
            <!-- Spinner -->
            <svg class="animate-spin h-3.5 w-3.5 shrink-0" viewBox="0 0 24 24" fill="none">
              <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"/>
              <path class="opacity-75" fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
            </svg>
            {{ statusMsg() }}
          </div>
        }

        <!-- Broadcast error -->
        @if (phase() === 'error') {
          <div class="border border-neon-red bg-neon-red/5 p-3 font-mono text-xs text-neon-red
                      space-y-1">
            <div class="font-bold">BROADCAST FAILED</div>
            <div class="text-neon-red/70 break-all">{{ statusMsg() }}</div>
          </div>
        }

        <!-- Success -->
        @if (phase() === 'success') {
          <div class="border border-neon-green bg-neon-green/5 p-3 font-mono text-xs
                      text-neon-green space-y-1.5">
            <div class="font-bold tracking-widest">OK // REPLACEMENT ACCEPTED BY NODE</div>
            <div class="text-terminal-ghost text-xs">REPLACEMENT TXID</div>
            <div class="text-neon-cyan break-all text-xs select-text">{{ resultTxid() }}</div>
          </div>
        }

      </div>

      <!-- Action bar -->
      <div class="flex items-center justify-end gap-3 px-5 py-4 border-t border-terminal-border">

        @switch (phase()) {
          @case ('preview') {
            <button class="btn-ghost" (click)="dismissed.emit()">ABORT</button>
            <button
              class="btn-danger flex items-center gap-2"
              [disabled]="!builtTx()"
              (click)="executeOverwrite()">
              <span class="text-sm leading-none">⊗</span>
              EXECUTE OVERWRITE
            </button>
          }

          @case ('error') {
            <button class="btn-ghost" (click)="dismissed.emit()">CLOSE</button>
            <button class="btn-danger flex items-center gap-2" (click)="executeOverwrite()">
              <span class="text-sm leading-none">⊗</span>
              RETRY
            </button>
          }

          @case ('build_error') {
            <button class="btn-ghost" (click)="dismissed.emit()">CLOSE</button>
          }

          @case ('success') {
            <button class="btn-primary" (click)="onSuccessClose()">CLOSE</button>
          }

          @default {
            <!-- signing / broadcasting — no-op button -->
            <button class="btn-danger opacity-40 cursor-not-allowed flex items-center gap-2" disabled>
              <span class="text-sm leading-none">⊗</span>
              {{ phase() === 'signing' ? 'SIGNING···' : 'BROADCASTING···' }}
            </button>
          }
        }

      </div>
    </div>
  `,
  styles: [`
    @keyframes fadeScaleIn {
      from { opacity: 0; transform: scale(0.96) translateY(4px); }
      to   { opacity: 1; transform: scale(1)    translateY(0);   }
    }
  `],
})
export class CancelDialogComponent {

  private readonly txBuilder = inject(TxBuilderService);
  private readonly wallet    = inject(WalletService);
  private readonly network   = inject(NetworkQueryService);
  private readonly bridge    = inject(TauriBridgeService);

  // ── Inputs / Outputs ──────────────────────────────────────────────────────

  readonly tx        = input.required<PendingTx>();
  readonly confirmed = output<void>();
  readonly dismissed = output<void>();

  // ── Local state ───────────────────────────────────────────────────────────

  private readonly _phase      = signal<CancelPhase>('preview');
  private readonly _statusMsg  = signal<string>('');
  private readonly _resultTxid = signal<string | null>(null);
  private readonly _builtTx    = signal<BuiltTransaction | null>(null);

  readonly phase      = this._phase.asReadonly();
  readonly statusMsg  = this._statusMsg.asReadonly();
  readonly resultTxid = this._resultTxid.asReadonly();
  readonly builtTx    = this._builtTx.asReadonly();

  // ── Template helpers ──────────────────────────────────────────────────────

  readonly truncate = truncateTxid;
  readonly fmt      = fmtSat;
  readonly ltc      = fmtLtc;
  readonly spv      = satPerVb;

  // ── Initialisation: build the replacement TX on mount ────────────────────
  // Runs in an effect so it re-builds if feeRates update while dialog is open.

  constructor() {
    effect(() => {
      const pendingTx  = this.tx();
      const feeRate    = this.network.feeRates().fastSatPerVb;
      const addrMap    = this.wallet.addressMap();

      // Reconstruct signable UTXOs from the pending TX's vin data
      const utxos = this._reconstructUtxos(pendingTx, addrMap);

      untracked(() => {
        if (utxos.length === 0) {
          this._phase.set('build_error');
          this._statusMsg.set(
            'Cannot recover UTXO values from mempool TX. ' +
            'Blockbook did not return input values. Refresh and retry.'
          );
          this._builtTx.set(null);
          return;
        }

        try {
          const built = this.txBuilder.buildCancelTx({
            originalTxid:    pendingTx.txid,
            originalFeeSat:  pendingTx.feeSat,
            utxos,
            feeMultiplier:   RBF_CANCEL_MULTIPLIER,
            feeRateSatPerVb: feeRate,
          });
          this._builtTx.set(built);
          // Reset to preview if a re-build happens (e.g. fee rate updated)
          if (this._phase() === 'build_error') this._phase.set('preview');
        } catch (err) {
          this._builtTx.set(null);
          this._phase.set('build_error');
          this._statusMsg.set(err instanceof Error ? err.message : String(err));
        }
      });
    });
  }

  // ── Core RBF execution ────────────────────────────────────────────────────

  async executeOverwrite(): Promise<void> {
    const built = this._builtTx();
    if (!built) return;

    try {
      // ── Phase 1: sign ───────────────────────────────────────────────────
      this._phase.set('signing');
      this._statusMsg.set('Deriving keys and signing inputs…');

      const signed = this.txBuilder.signAndFinalize(built);

      // ── Phase 2: broadcast ──────────────────────────────────────────────
      this._phase.set('broadcasting');
      this._statusMsg.set(`Broadcasting ${signed.vsize} vB TX to Litecoin network…`);

      const replacementTxid = await this.bridge.broadcastTx(signed.hex);

      // ── Phase 3: update local state + force mempool refresh ─────────────
      this.wallet.markTxCancelled(this.tx().txid, replacementTxid);
      // Invalidate TanStack Query cache so the mempool list updates immediately
      await this.network.invalidateMempool();

      this._resultTxid.set(replacementTxid);
      this._phase.set('success');

    } catch (err) {
      this._phase.set('error');
      this._statusMsg.set(err instanceof Error ? err.message : String(err));
    }
  }

  onSuccessClose(): void {
    this.confirmed.emit();
  }

  // ── UTXO reconstruction ───────────────────────────────────────────────────
  // Rebuilds signable Utxo objects from the pending TX's input list.
  // Requires Blockbook to have returned `vin.value` (it does when verbose=true).

  private _reconstructUtxos(
    tx:      PendingTx,
    addrMap: ReadonlyMap<string, import('../../core/models/wallet.models').DerivedAddress>,
  ): Utxo[] {
    const result: Utxo[] = [];

    for (const input of tx.inputs) {
      if (input.address == null || input.valueSat == null) continue;
      const derived = addrMap.get(input.address);
      if (!derived) continue; // not our input (shouldn't happen on a wallet TX)

      result.push({
        txid:      input.txid,
        vout:      input.vout,
        valueSat:  input.valueSat,
        address:   input.address,
        path:      derived.path,
        confirmed: true, // the UTXO was confirmed before this TX spent it
      });
    }

    return result;
  }
}
