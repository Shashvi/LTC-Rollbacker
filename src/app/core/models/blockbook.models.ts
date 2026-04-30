// ─── Blockbook REST API response shapes ──────────────────────────────────────
// Ref: https://github.com/trezor/blockbook/blob/master/docs/api.md

export interface BlockbookUtxo {
  txid:          string;
  vout:          number;
  value:         string;   // satoshis as decimal string
  height:        number;   // 0 = unconfirmed
  confirmations: number;
  lockTime?:     number;
  coinbase?:     boolean;
}

// Returned by /api/v2/utxo/{xpub} — same as BlockbookUtxo but includes address field
export interface BlockbookXpubUtxo extends BlockbookUtxo {
  address: string;
  path?:   string;   // relative path from account node, e.g. "m/0/5"
}

export interface BlockbookVin {
  txid?:      string;
  vout?:      number;
  sequence?:  number;
  n?:         number;
  addresses?: string[];
  isAddress?: boolean;
  value?:     string;      // satoshis as decimal string
  coinbase?:  string;
}

export interface BlockbookVout {
  value:     string;       // satoshis as decimal string
  n:         number;
  spent?:    boolean;
  spentTxId?:    string;
  spentIndex?:   number;
  spentHeight?:  number;
  addresses: string[];
  isAddress: boolean;
}

export interface BlockbookTx {
  txid:          string;
  version?:      number;
  vin:           BlockbookVin[];
  vout:          BlockbookVout[];
  blockHash?:    string;
  blockHeight?:  number;   // -1 or absent = mempool
  confirmations: number;
  blockTime?:    number;   // unix seconds
  size?:         number;
  vsize?:        number;
  weight?:       number;
  value?:        string;
  valueIn?:      string;
  fees:          string;   // satoshis as decimal string
  hex?:          string;
}

export interface BlockbookAddressDetail {
  address:            string;
  balance:            string;
  totalReceived:      string;
  totalSent:          string;
  unconfirmedBalance: string;
  unconfirmedTxs:     number;
  txs:                number;
  transactions?:      BlockbookTx[];
  page?:              number;
  totalPages?:        number;
  itemsOnPage?:       number;
}

export interface BlockbookFeeEstimate {
  result: string;          // LTC per kB as decimal string; "-1" means unknown
}

// ─── Domain fee rates ─────────────────────────────────────────────────────────

export interface FeeRates {
  readonly fastSatPerVb:   number;  // target 1-block
  readonly mediumSatPerVb: number;  // target 3-block
  readonly slowSatPerVb:   number;  // target 6-block
}

export const DEFAULT_FEE_RATES: FeeRates = {
  fastSatPerVb:   20,
  mediumSatPerVb: 10,
  slowSatPerVb:    5,
};

// ─── Query state ──────────────────────────────────────────────────────────────

export type SyncStatus = 'idle' | 'syncing' | 'ok' | 'error';

export interface NetworkSyncState {
  utxoStatus:    SyncStatus;
  mempoolStatus: SyncStatus;
  feeStatus:     SyncStatus;
  lastSyncedAt:  number | null;   // unix ms
  activeEndpoint: string;
}
