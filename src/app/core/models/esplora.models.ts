// ─── Esplora / mempool.space REST API response shapes ─────────────────────────
// Used by litecoinspace.org (mempool.space fork for LTC mainnet).
// Ref: https://mempool.space/docs/api/rest

export interface EsploraUtxo {
  txid:   string;
  vout:   number;
  status: EsploraStatus;
  value:  number;   // satoshis as number (not string)
}

export interface EsploraStatus {
  confirmed:    boolean;
  block_height?: number;
  block_hash?:   string;
  block_time?:   number;   // unix seconds
}

export interface EsploraVin {
  txid:     string;
  vout:     number;
  sequence: number;
  prevout?: EsploraVout;  // populated in full tx queries; absent for coinbase
}

export interface EsploraVout {
  scriptpubkey_address?: string;   // absent for OP_RETURN
  value:                 number;   // satoshis
}

export interface EsploraTx {
  txid:    string;
  vin:     EsploraVin[];
  vout:    EsploraVout[];
  fee:     number;    // satoshis
  weight?: number;
  status:  EsploraStatus;
}

// GET /api/v1/fees/recommended — values are sat/vB already, no conversion needed
export interface EsploraFees {
  fastestFee:  number;
  halfHourFee: number;
  hourFee:     number;
  economyFee:  number;
  minimumFee:  number;
}
