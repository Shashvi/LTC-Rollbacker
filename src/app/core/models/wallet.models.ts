// ─── Address ─────────────────────────────────────────────────────────────────

export interface DerivedAddress {
  readonly index:     number;
  readonly path:      string;   // full BIP84 path e.g. m/84'/2'/0'/0/3
  readonly address:   string;   // ltc1q...
  readonly publicKey: string;   // hex-encoded compressed pubkey
  readonly isChange:  boolean;
}

// ─── UTXO ────────────────────────────────────────────────────────────────────

export interface Utxo {
  readonly txid:       string;
  readonly vout:       number;
  readonly valueSat:   number;  // satoshis
  readonly address:    string;
  readonly path:       string;  // derivation path — needed for signing
  readonly confirmed:  boolean;
}

// ─── Transaction ─────────────────────────────────────────────────────────────

export type TxStatus = 'pending' | 'confirmed' | 'cancelled';

export interface PendingTx {
  readonly txid:       string;
  readonly feeSat:     number;
  readonly valueSat:   number;  // net value out (negative = spend)
  readonly inputs:     ReadonlyArray<TxInput>;
  readonly outputs:    ReadonlyArray<TxOutput>;
  readonly timestamp:  number;  // unix ms
  readonly rbfEnabled: boolean;
  status:              TxStatus;
  replacedBy?:         string;  // txid of the replacement tx
}

export interface TxInput {
  readonly txid:      string;
  readonly vout:      number;
  readonly sequence:  number;
  readonly address?:  string;
  /** Satoshi value of this input — populated from Blockbook vin.value. Required for RBF signing. */
  readonly valueSat?: number;
}

export interface TxOutput {
  readonly address: string;
  readonly valueSat: number;
}

// ─── RBF ─────────────────────────────────────────────────────────────────────

export interface RbfCancelParams {
  readonly originalTxid: string;
  readonly utxos:        ReadonlyArray<Utxo>;
  readonly changeAddress: DerivedAddress;
  readonly originalFeeSat: number;
  readonly feeMultiplier: 2 | 3;
}

export interface RbfResult {
  readonly replacementTxid: string;
  readonly newFeeSat:       number;
  readonly hex:             string;
}

// ─── Account ─────────────────────────────────────────────────────────────────

export interface WalletAccount {
  readonly accountIndex:     number;
  readonly xpub:             string;
  readonly externalAddresses: ReadonlyArray<DerivedAddress>;
  readonly changeAddresses:   ReadonlyArray<DerivedAddress>;
  currentExternalIndex:      number;
  currentChangeIndex:        number;
}

// ─── Wallet state ─────────────────────────────────────────────────────────────

export type WalletStatus =
  | 'uninitialized'
  | 'loading'
  | 'ready'
  | 'locked'
  | 'error';

export interface WalletState {
  readonly status:       WalletStatus;
  readonly mnemonic:     string | null;  // held in memory only; never persisted plaintext
  readonly accounts:     ReadonlyArray<WalletAccount>;
  readonly activeIndex:  number;
  readonly pendingTxs:   ReadonlyArray<PendingTx>;
  readonly utxos:        ReadonlyArray<Utxo>;
  readonly error:        string | null;
}

export const INITIAL_WALLET_STATE: WalletState = {
  status:      'uninitialized',
  mnemonic:    null,
  accounts:    [],
  activeIndex: 0,
  pendingTxs:  [],
  utxos:       [],
  error:       null,
};
