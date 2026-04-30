import { Injectable, computed, signal } from '@angular/core';
import * as bitcoin                  from 'bitcoinjs-lib';
import { generateMnemonic, validateMnemonic,
         mnemonicToSeedSync, mnemonicToSeed } from '@scure/bip39';
import { wordlist as ENGLISH }        from '@scure/bip39/wordlists/english.js';
import { HDKey }                      from '@scure/bip32';
import * as ecc                       from '@bitcoinerlab/secp256k1';
import ECPairFactory                  from 'ecpair';

import { LITECOIN, RBF_SEQUENCE } from '../constants/network.const';
import type {
  DerivedAddress,
  PendingTx,
  RbfCancelParams,
  Utxo,
  WalletAccount,
  WalletState,
} from '../models/wallet.models';
import { INITIAL_WALLET_STATE as INIT } from '../models/wallet.models';

// @scure/bip32 Litecoin BIP32 version bytes
const LTC_VERSIONS = { public: 0x019da462, private: 0x019d9cfe } as const;

const ECPair = ECPairFactory(ecc);

// Pre-derive this many addresses per chain on account load.
const LOOKAHEAD = 20;

// ─── Service ─────────────────────────────────────────────────────────────────

@Injectable({ providedIn: 'root' })
export class WalletService {

  // ── State ──────────────────────────────────────────────────────────────────
  private readonly _state = signal<WalletState>(INIT);

  readonly state          = this._state.asReadonly();
  readonly activeAccount  = computed(() => {
    const s = this._state();
    return s.accounts[s.activeIndex] ?? null;
  });
  readonly receiveAddress = computed<DerivedAddress | null>(() => {
    const acct = this.activeAccount();
    return acct?.externalAddresses[acct.currentExternalIndex] ?? null;
  });
  readonly changeAddress  = computed<DerivedAddress | null>(() => {
    const acct = this.activeAccount();
    return acct?.changeAddresses[acct.currentChangeIndex] ?? null;
  });
  readonly balance        = computed<number>(() =>
    this._state().utxos.reduce((sum, u) => sum + u.valueSat, 0)
  );
  readonly pendingTxs     = computed(() =>
    this._state().pendingTxs.filter(tx => tx.status === 'pending')
  );
  // O(1) address → DerivedAddress lookup — consumed by NetworkQueryService
  readonly addressMap     = computed<ReadonlyMap<string, DerivedAddress>>(() => {
    const acct = this.activeAccount();
    if (!acct) return new Map();
    const m = new Map<string, DerivedAddress>();
    for (const a of acct.externalAddresses) m.set(a.address, a);
    for (const a of acct.changeAddresses)   m.set(a.address, a);
    return m;
  });

  // ── Mnemonic ───────────────────────────────────────────────────────────────

  generateMnemonic(strength: 128 | 256 = 256): string {
    // @scure/bip39: generateMnemonic(wordlist, strength)
    return generateMnemonic(ENGLISH, strength);
  }

  validateMnemonic(mnemonic: string): boolean {
    return validateMnemonic(mnemonic, ENGLISH);
  }

  // ── Wallet initialisation ─────────────────────────────────────────────────

  async initializeWallet(mnemonic: string, passphrase = ''): Promise<void> {
    if (!validateMnemonic(mnemonic, ENGLISH)) {
      throw new Error('INVALID_MNEMONIC');
    }

    this._state.update(s => ({ ...s, status: 'loading', error: null }));

    try {
      const seed    = await mnemonicToSeed(mnemonic, passphrase);
      const root    = HDKey.fromMasterSeed(seed, LTC_VERSIONS);
      const account = this._deriveAccount(root, 0);

      this._state.set({
        ...INIT,
        status:     'ready',
        mnemonic,
        accounts:   [account],
        activeIndex: 0,
      });
    } catch (err) {
      this._state.update(s => ({
        ...s,
        status: 'error',
        error:  err instanceof Error ? err.message : String(err),
      }));
      throw err;
    }
  }

  lock(): void {
    // Wipe mnemonic from memory; keep derived public data for display.
    this._state.update(s => ({ ...s, status: 'locked', mnemonic: null }));
  }

  // ── HD derivation ─────────────────────────────────────────────────────────

  private _deriveAccount(root: HDKey, accountIndex: number): WalletAccount {
    // m/84'/2'/{accountIndex}'
    const accountNode = root.derive(`m/84'/2'/${accountIndex}'`);

    const external: DerivedAddress[] = [];
    const change:   DerivedAddress[] = [];

    for (let i = 0; i < LOOKAHEAD; i++) {
      external.push(this._deriveAddress(accountNode, 0, i, accountIndex));
      change.push(this._deriveAddress(accountNode, 1, i, accountIndex));
    }

    return {
      accountIndex,
      xpub:             accountNode.publicExtendedKey,
      externalAddresses: external,
      changeAddresses:   change,
      currentExternalIndex: 0,
      currentChangeIndex:   0,
    };
  }

  private _deriveAddress(
    accountNode: HDKey,
    chain: 0 | 1,
    index: number,
    accountIndex: number,
  ): DerivedAddress {
    const child = accountNode.deriveChild(chain).deriveChild(index);

    if (!child.publicKey) throw new Error(`No public key at ${chain}/${index}`);

    const { address } = bitcoin.payments.p2wpkh({
      pubkey:  Buffer.from(child.publicKey),
      network: LITECOIN,
    });

    if (!address) throw new Error(`Failed to derive address at ${chain}/${index}`);

    return {
      index,
      path:      `m/84'/2'/${accountIndex}'/${chain}/${index}`,
      address,
      publicKey: Buffer.from(child.publicKey).toString('hex'),
      isChange:  chain === 1,
    };
  }

  // Expand lookahead window when the scanner detects usage at the edge.
  expandLookahead(chain: 'external' | 'change', upToIndex: number): void {
    const acct = this.activeAccount();
    if (!acct || !this._state().mnemonic) return;

    const seed      = mnemonicToSeedSync(this._state().mnemonic!);
    const root      = HDKey.fromMasterSeed(seed, LTC_VERSIONS);
    const acctNode  = root.derive(`m/84'/2'/${acct.accountIndex}'`);
    const chainIdx  = chain === 'external' ? 0 : 1;
    const existing  = chain === 'external' ? acct.externalAddresses : acct.changeAddresses;
    const newAddrs: DerivedAddress[] = [];

    for (let i = existing.length; i <= upToIndex + LOOKAHEAD; i++) {
      newAddrs.push(this._deriveAddress(acctNode, chainIdx as 0 | 1, i, acct.accountIndex));
    }

    this._state.update(s => {
      const accounts = s.accounts.map(a => {
        if (a.accountIndex !== acct.accountIndex) return a;
        return chain === 'external'
          ? { ...a, externalAddresses: [...a.externalAddresses, ...newAddrs] }
          : { ...a, changeAddresses:   [...a.changeAddresses,   ...newAddrs] };
      });
      return { ...s, accounts };
    });
  }

  advanceChangeIndex(): void {
    this._state.update(s => {
      const accounts = s.accounts.map((a, i) => {
        if (i !== s.activeIndex) return a;
        return {
          ...a,
          currentChangeIndex: Math.min(
            a.currentChangeIndex + 1,
            a.changeAddresses.length - 1,
          ),
        };
      });
      return { ...s, accounts };
    });
  }

  advanceExternalIndex(): void {
    this._state.update(s => {
      const accounts = s.accounts.map((a, i) => {
        if (i !== s.activeIndex) return a;
        return {
          ...a,
          currentExternalIndex: Math.min(
            a.currentExternalIndex + 1,
            a.externalAddresses.length - 1,
          ),
        };
      });
      return { ...s, accounts };
    });
  }

  // ── UTXO & pending TX cache (populated by the network service) ────────────

  setUtxos(utxos: Utxo[]): void {
    this._state.update(s => ({ ...s, utxos }));
  }

  setPendingTxs(txs: PendingTx[]): void {
    this._state.update(s => ({ ...s, pendingTxs: txs }));
  }

  /**
   * Smart merge from the network polling layer:
   * - Existing `cancelled` entries are never overwritten.
   * - Existing `pending` entries no longer in mempool are promoted to `confirmed`.
   * - New entries not yet tracked are appended.
   */
  upsertPendingTxs(incoming: PendingTx[]): void {
    this._state.update(s => {
      const existingMap = new Map(s.pendingTxs.map(tx => [tx.txid, tx]));
      const incomingIds = new Set(incoming.map(t => t.txid));

      // Promote pending → confirmed for anything that left the mempool
      for (const [txid, tx] of existingMap) {
        if (tx.status === 'pending' && !incomingIds.has(txid)) {
          existingMap.set(txid, { ...tx, status: 'confirmed' });
        }
      }

      // Insert new entries; never overwrite cancelled
      for (const tx of incoming) {
        const existing = existingMap.get(tx.txid);
        if (!existing) {
          existingMap.set(tx.txid, tx);
        } else if (existing.status !== 'cancelled') {
          // Refresh fee/status but keep our local status if already set
          existingMap.set(tx.txid, { ...tx, status: existing.status });
        }
      }

      return { ...s, pendingTxs: [...existingMap.values()] };
    });
  }

  markTxCancelled(originalTxid: string, replacementTxid: string): void {
    this._state.update(s => ({
      ...s,
      pendingTxs: s.pendingTxs.map(tx =>
        tx.txid === originalTxid
          ? { ...tx, status: 'cancelled' as const, replacedBy: replacementTxid }
          : tx,
      ),
    }));
  }

  // ── Transaction construction ──────────────────────────────────────────────

  /**
   * Build a standard P2WPKH transaction with RBF enabled on all inputs.
   * The psbt is returned unsigned — call signAndFinalize() to complete.
   */
  buildTx(params: {
    utxos:         ReadonlyArray<Utxo>;
    recipientAddr: string;
    amountSat:     number;
    feeSat:        number;
    changeAddr:    DerivedAddress;
  }): bitcoin.Psbt {
    const { utxos, recipientAddr, amountSat, feeSat, changeAddr } = params;

    const totalIn  = utxos.reduce((s, u) => s + u.valueSat, 0);
    const changeSat = totalIn - amountSat - feeSat;

    if (changeSat < 0) throw new Error('INSUFFICIENT_FUNDS');

    const psbt = new bitcoin.Psbt({ network: LITECOIN });

    for (const utxo of utxos) {
      psbt.addInput({
        hash:             utxo.txid,
        index:            utxo.vout,
        sequence:         RBF_SEQUENCE,   // BIP 125 opt-in
        witnessUtxo: {
          script: bitcoin.address.toOutputScript(utxo.address, LITECOIN),
          value:  utxo.valueSat,
        },
      });
    }

    psbt.addOutput({ address: recipientAddr, value: amountSat });

    // Omit change output below dust threshold to avoid junk UTXOs
    if (changeSat >= 546) {
      psbt.addOutput({ address: changeAddr.address, value: changeSat });
    }

    return psbt;
  }

  /**
   * Build a cancel-RBF transaction: same inputs, single self-sweep output,
   * fee multiplied by feeMultiplier.  Returns a signed hex string.
   */
  buildCancelTx(params: RbfCancelParams): string {
    const { utxos, changeAddress, originalFeeSat, feeMultiplier } = params;

    const mnemonic = this._state().mnemonic;
    if (!mnemonic) throw new Error('WALLET_LOCKED');

    const totalIn  = utxos.reduce((s, u) => s + u.valueSat, 0);
    const newFee   = originalFeeSat * feeMultiplier;
    const sweepAmt = totalIn - newFee;

    if (sweepAmt <= 0) throw new Error('FEE_EXCEEDS_INPUT_VALUE');

    const psbt = new bitcoin.Psbt({ network: LITECOIN });

    for (const utxo of utxos) {
      psbt.addInput({
        hash:        utxo.txid,
        index:       utxo.vout,
        sequence:    RBF_SEQUENCE,
        witnessUtxo: {
          script: bitcoin.address.toOutputScript(utxo.address, LITECOIN),
          value:  utxo.valueSat,
        },
      });
    }

    psbt.addOutput({ address: changeAddress.address, value: sweepAmt });

    // Sign every input
    const seed = mnemonicToSeedSync(mnemonic);
    const root = HDKey.fromMasterSeed(seed, LTC_VERSIONS);

    utxos.forEach((utxo, idx) => {
      const node = root.derive(utxo.path);
      if (!node.privateKey) throw new Error(`No private key at path ${utxo.path}`);

      const keyPair = ECPair.fromPrivateKey(Buffer.from(node.privateKey), { network: LITECOIN });
      psbt.signInput(idx, keyPair);
    });

    psbt.finalizeAllInputs();
    return psbt.extractTransaction().toHex();
  }

  /**
   * Sign a pre-built PSBT using derived private keys.
   * Each input's utxo path must be provided via the utxos array (same order).
   */
  signAndFinalize(psbt: bitcoin.Psbt, utxos: ReadonlyArray<Utxo>): string {
    const mnemonic = this._state().mnemonic;
    if (!mnemonic) throw new Error('WALLET_LOCKED');

    const seed = mnemonicToSeedSync(mnemonic);
    const root = HDKey.fromMasterSeed(seed, LTC_VERSIONS);

    utxos.forEach((utxo, idx) => {
      const node = root.derive(utxo.path);
      if (!node.privateKey) throw new Error(`No private key at path ${utxo.path}`);

      const keyPair = ECPair.fromPrivateKey(Buffer.from(node.privateKey), { network: LITECOIN });
      psbt.signInput(idx, keyPair);
    });

    psbt.finalizeAllInputs();
    return psbt.extractTransaction().toHex();
  }

  // ── Address lookup helpers ────────────────────────────────────────────────

  findAddressByAddress(address: string): DerivedAddress | null {
    const acct = this.activeAccount();
    if (!acct) return null;

    return (
      acct.externalAddresses.find(a => a.address === address) ??
      acct.changeAddresses.find(a => a.address === address) ??
      null
    );
  }

  isOwnAddress(address: string): boolean {
    return this.findAddressByAddress(address) !== null;
  }

  getAllOwnAddresses(): string[] {
    const acct = this.activeAccount();
    if (!acct) return [];
    return [
      ...acct.externalAddresses.map(a => a.address),
      ...acct.changeAddresses.map(a => a.address),
    ];
  }
}
