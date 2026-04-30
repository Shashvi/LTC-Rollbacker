import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  inject,
  output,
  signal,
} from '@angular/core';
import { NgClass } from '@angular/common';

import { TxBuilderService }     from '../../core/services/tx-builder.service';
import { TauriBridgeService }   from '../../core/services/tauri-bridge.service';
import { NetworkQueryService }  from '../../core/services/network-query.service';
import { selectUtxos }          from '../../core/utils/coin-selection.util';
import { SATS_PER_LTC }         from '../../core/constants/network.const';

type Step = 'form' | 'sending' | 'done' | 'error';
type Tier = 'slow' | 'medium' | 'fast' | 'custom';

// Loose pattern — final validation done by bitcoinjs-lib in TxBuilderService
const LTC_ADDR_RE = /^[LMltc][a-zA-Z0-9]{25,}$/;

@Component({
  selector:         'app-send-transaction',
  standalone:       true,
  changeDetection:  ChangeDetectionStrategy.OnPush,
  imports:          [NgClass],
  template: `
    <!-- Backdrop -->
    <div
      class="fixed inset-0 z-40 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
      (click)="onBackdropClick($event)">

      <!-- Modal card — stopPropagation so inner clicks don't hit the backdrop -->
      <div
        class="relative w-full max-w-md glass-panel border border-terminal-border font-mono shadow-2xl"
        (click)="$event.stopPropagation()">

        <!-- Header -->
        <div class="flex items-center justify-between px-5 py-4 border-b border-terminal-border">
          <span class="text-xs tracking-widest uppercase text-neon-cyan">
            &gt; SEND LITECOIN
          </span>
          <button
            type="button"
            class="text-terminal-ghost hover:text-neon-red transition-colors duration-100 text-lg leading-none"
            (click)="close.emit()">
            ✕
          </button>
        </div>

        <!-- ── FORM step ───────────────────────────────────────────────── -->
        @if (step() === 'form') {
          <div class="px-5 py-5 space-y-5">

            <!-- Recipient -->
            <div class="space-y-1.5">
              <label class="text-xs text-terminal-ghost tracking-widest uppercase">
                RECIPIENT ADDRESS
              </label>
              <input
                type="text"
                class="w-full bg-zinc-950 border border-zinc-700 rounded-sm px-3 py-2
                       text-xs text-neon-cyan placeholder-terminal-ghost outline-none
                       focus:border-neon-cyan transition-all duration-150"
                placeholder="ltc1q… / L… / M…"
                autocomplete="off"
                spellcheck="false"
                [value]="destAddress()"
                (input)="destAddress.set($any($event.target).value.trim())" />
            </div>

            <!-- Amount -->
            <div class="space-y-1.5">
              <div class="flex items-center justify-between">
                <label class="text-xs text-terminal-ghost tracking-widest uppercase">AMOUNT</label>
                <button
                  type="button"
                  class="text-xs text-neon-amber hover:opacity-70 transition-opacity duration-100"
                  (click)="setMax()">
                  MAX {{ maxLtcDisplay() }} LTC
                </button>
              </div>
              <div class="relative">
                <input
                  type="text"
                  inputmode="decimal"
                  class="w-full bg-zinc-950 border border-zinc-700 rounded-sm px-3 py-2 pr-12
                         text-xs text-neon-green placeholder-terminal-ghost outline-none
                         focus:border-neon-green transition-all duration-150"
                  placeholder="0.00000000"
                  [value]="amountLtcStr()"
                  (input)="onAmountInput($any($event.target).value)" />
                <span class="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-terminal-ghost pointer-events-none">
                  LTC
                </span>
              </div>
            </div>

            <!-- Fee rate selector -->
            <div class="space-y-2">
              <label class="text-xs text-terminal-ghost tracking-widest uppercase">FEE RATE</label>

              <!-- Preset tier buttons -->
              <div class="grid grid-cols-3 gap-2">
                @for (opt of feeOptions(); track opt.key) {
                  <button
                    type="button"
                    class="border rounded-sm py-2 px-1 text-xs transition-colors duration-100 w-full"
                    [ngClass]="activeTier() === opt.key
                      ? 'border-neon-cyan bg-neon-cyan/10 text-neon-cyan'
                      : 'border-zinc-700 text-terminal-ghost hover:border-zinc-500 hover:text-zinc-300'"
                    (click)="selectTier(opt.key)">
                    <div class="font-bold">{{ opt.label }}</div>
                    <div class="text-[10px] opacity-60">{{ opt.rate }} sat/vB</div>
                  </button>
                }
              </div>

              <!-- Custom sat/vB input -->
              <div class="flex items-center gap-2">
                <input
                  type="number"
                  min="1"
                  step="1"
                  class="w-full bg-zinc-950 border rounded-sm px-3 py-2 text-xs outline-none
                         transition-colors duration-100 placeholder-terminal-ghost"
                  [ngClass]="activeTier() === 'custom'
                    ? 'border-neon-cyan text-neon-cyan'
                    : 'border-zinc-700 text-terminal-ghost'"
                  placeholder="custom"
                  [value]="activeTier() === 'custom' ? customFeeStr() : ''"
                  (focus)="onCustomFocus()"
                  (input)="onCustomFeeInput($any($event.target).value)" />
                <span class="text-xs text-terminal-ghost whitespace-nowrap">sat/vB</span>
              </div>
            </div>

            <!-- Fee / total summary -->
            <div class="bg-zinc-950 border border-zinc-800 rounded-sm px-4 py-3 space-y-1.5 text-xs">
              <div class="flex justify-between">
                <span class="text-terminal-ghost">Est. fee</span>
                <span class="text-neon-amber">{{ feeEstimateSat() }} sat</span>
              </div>
              @if (amountSats() > 0) {
                <div class="flex justify-between border-t border-zinc-800 pt-1.5">
                  <span class="text-terminal-ghost">Total</span>
                  <span class="text-neon-green">{{ totalDisplay() }} LTC</span>
                </div>
              }
            </div>

            <!-- Validation error -->
            @if (validationError()) {
              <div class="text-xs text-neon-red">ERR: {{ validationError() }}</div>
            }

            <!-- Send -->
            <button
              type="button"
              class="btn-primary w-full flex items-center justify-center gap-2 text-sm"
              [disabled]="!canSend()"
              [class.opacity-40]="!canSend()"
              (click)="onSend()">
              <span>▶</span>
              <span>BROADCAST TRANSACTION</span>
            </button>

          </div>
        }

        <!-- ── SENDING step ─────────────────────────────────────────────── -->
        @if (step() === 'sending') {
          <div class="px-5 py-12 flex flex-col items-center gap-4">
            <svg class="animate-spin h-8 w-8 text-neon-cyan" viewBox="0 0 24 24" fill="none">
              <circle class="opacity-25" cx="12" cy="12" r="10"
                      stroke="currentColor" stroke-width="3"/>
              <path class="opacity-75" fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
            </svg>
            <span class="text-xs text-neon-amber tracking-widest">BROADCASTING···</span>
          </div>
        }

        <!-- ── DONE step ────────────────────────────────────────────────── -->
        @if (step() === 'done') {
          <div class="px-5 py-8 space-y-5">
            <div class="text-center space-y-2">
              <div class="text-2xl text-neon-green">✓</div>
              <div class="text-xs text-neon-green tracking-widest uppercase">TRANSACTION BROADCAST</div>
            </div>
            <div class="bg-zinc-950 border border-zinc-800 rounded-sm px-4 py-3 space-y-1.5">
              <div class="text-xs text-terminal-ghost tracking-widest uppercase">TXID</div>
              <div class="text-xs text-neon-cyan break-all select-text leading-relaxed">
                {{ sentTxid() }}
              </div>
            </div>
            <button
              type="button"
              class="btn-primary w-full text-sm"
              (click)="close.emit()">
              CLOSE
            </button>
          </div>
        }

        <!-- ── ERROR step ───────────────────────────────────────────────── -->
        @if (step() === 'error') {
          <div class="px-5 py-8 space-y-5">
            <div class="text-center space-y-2">
              <div class="text-2xl text-neon-red">✕</div>
              <div class="text-xs text-neon-red tracking-widest uppercase">BROADCAST FAILED</div>
            </div>
            <div class="bg-zinc-950 border border-neon-red/30 rounded-sm px-4 py-3">
              <div class="text-xs text-neon-red break-all select-text leading-relaxed">
                {{ errorMsg() }}
              </div>
            </div>
            <div class="grid grid-cols-2 gap-3">
              <button type="button" class="btn-ghost w-full text-sm" (click)="step.set('form')">TRY AGAIN</button>
              <button type="button" class="btn-primary w-full text-sm" (click)="close.emit()">CLOSE</button>
            </div>
          </div>
        }

      </div>
    </div>
  `,
})
export class SendTransactionComponent implements OnInit {

  readonly close = output<void>();

  private readonly txBuilder = inject(TxBuilderService);
  private readonly bridge    = inject(TauriBridgeService);
  private readonly network   = inject(NetworkQueryService);

  // ── Form state ─────────────────────────────────────────────────────────────

  readonly destAddress  = signal('');
  readonly amountLtcStr = signal('');
  readonly isMax        = signal(false);

  // Tracks which fee tier is active; 'custom' when the user typed manually
  readonly activeTier   = signal<Tier>('medium');
  // The raw string in the custom sat/vB input
  readonly customFeeStr = signal('');
  // The resolved fee rate used for all computations
  readonly feeRate      = computed<number>(() => {
    if (this.activeTier() === 'custom') {
      const n = parseInt(this.customFeeStr(), 10);
      return isFinite(n) && n >= 1 ? n : 1;
    }
    const r = this.network.feeRates();
    switch (this.activeTier()) {
      case 'fast':   return r.fastSatPerVb;
      case 'medium': return r.mediumSatPerVb;
      case 'slow':   return r.slowSatPerVb;
      default: return r.slowSatPerVb
    }
  });

  // ── Flow state ─────────────────────────────────────────────────────────────

  readonly step     = signal<Step>('form');
  readonly sentTxid = signal('');
  readonly errorMsg = signal('');

  // ── Derived ────────────────────────────────────────────────────────────────

  readonly feeOptions = computed(() => {
    const r = this.network.feeRates();
    return [
      { key: 'slow'   as Tier, label: 'SLOW',   rate: r.slowSatPerVb   },
      { key: 'medium' as Tier, label: 'MEDIUM',  rate: r.mediumSatPerVb },
      { key: 'fast'   as Tier, label: 'FAST',    rate: r.fastSatPerVb   },
    ];
  });

  readonly amountSats = computed<number>(() => {
    if (this.isMax()) return this.txBuilder.estimateMaxSend(this.feeRate()).amountSat;
    const n = parseFloat(this.amountLtcStr());
    if (!isFinite(n) || n <= 0) return 0;
    return Math.round(n * SATS_PER_LTC);
  });

  readonly feeEstimateSat = computed<number>(() => {
    const addr  = this.destAddress().trim();
    const rate  = this.feeRate();
    if (this.isMax()) return this.txBuilder.estimateMaxSend(rate, addr).feeSat;
    const sats      = this.amountSats();
    const utxos     = this.txBuilder.confirmedUtxos();
    const scriptLen = this.txBuilder.recipientScriptLen(addr);
    if (sats <= 0 || utxos.length === 0) return this.txBuilder.quoteFee(rate, addr).feeSat;
    try {
      return selectUtxos(utxos, sats, rate, scriptLen).feeSat;
    } catch {
      return this.txBuilder.quoteFee(rate, addr).feeSat;
    }
  });

  readonly maxLtcDisplay = computed(() =>
    (this.txBuilder.estimateMaxSend(this.feeRate(), this.destAddress().trim()).amountSat / SATS_PER_LTC).toFixed(8)
  );

  readonly totalDisplay = computed(() =>
    ((this.amountSats() + this.feeEstimateSat()) / SATS_PER_LTC).toFixed(8)
  );

  readonly validationError = computed((): string | null => {
    const addr = this.destAddress().trim();
    const sats = this.amountSats();
    const bal  = this.txBuilder.confirmedBalance();

    if (!addr || addr.length <= 10) return null;
    if (!LTC_ADDR_RE.test(addr)) return 'Invalid Litecoin address format';
    if (!this.isMax() && sats <= 0) return null;
    if (sats > bal) return `Insufficient funds — confirmed: ${bal} sat`;
    if (!this.isMax() && sats <= 546) return 'Amount below dust threshold (546 sat)';
    return null;
  });

  readonly canSend = computed(() => {
    const addr = this.destAddress().trim();
    const sats = this.amountSats();
    const bal  = this.txBuilder.confirmedBalance();
    return (
      LTC_ADDR_RE.test(addr) &&
      (this.isMax() ? bal > 0 : sats > 546 && sats <= bal) &&
      !this.validationError() &&
      this.step() === 'form'
    );
  });

  // ── Lifecycle ──────────────────────────────────────────────────────────────

  ngOnInit(): void {
    // Default to medium tier; feeRate computed derives the value reactively
    this.activeTier.set('medium');
  }

  // ── Fee selection handlers ─────────────────────────────────────────────────

  selectTier(tier: Tier): void {
    this.activeTier.set(tier);
    this.customFeeStr.set('');
  }

  onCustomFocus(): void {
    this.activeTier.set('custom');
  }

  onCustomFeeInput(raw: string): void {
    this.activeTier.set('custom');
    // Strip non-digits; enforce minimum 1
    const digits = raw.replace(/\D/g, '');
    this.customFeeStr.set(digits);
  }

  // ── Amount handlers ────────────────────────────────────────────────────────

  onAmountInput(raw: string): void {
    this.isMax.set(false);
    this.amountLtcStr.set(raw);
  }

  setMax(): void {
    this.isMax.set(true);
    const m = this.txBuilder.estimateMaxSend(this.feeRate());
    this.amountLtcStr.set((m.amountSat / SATS_PER_LTC).toFixed(8));
  }

  // ── Modal / send handlers ──────────────────────────────────────────────────

  onBackdropClick(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.close.emit();
  }

  async onSend(): Promise<void> {
    if (!this.canSend()) return;

    this.step.set('sending');

    try {
      const built  = this.txBuilder.buildTransaction({
        toAddress:       this.destAddress().trim(),
        amountSat:       this.amountSats(),
        feeRateSatPerVb: this.feeRate(),
        isMax:           this.isMax(),
      });
      const signed = this.txBuilder.signAndFinalize(built);
      const txid   = await this.bridge.broadcastTx(signed.hex);

      this.sentTxid.set(txid || signed.txid);
      this.step.set('done');
      await this.network.invalidateAll();
    } catch (err) {
      this.errorMsg.set(err instanceof Error ? err.message : String(err));
      this.step.set('error');
    }
  }
}
