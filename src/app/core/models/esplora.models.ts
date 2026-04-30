// ─── Esplora / mempool.space REST API response shapes ─────────────────────────
// Used by litecoinspace.org (mempool.space fork for LTC mainnet).
// Ref: https://mempool.space/docs/api/rest

export interface EsploraUtxo {
  txid:   string;
  vout:   number;
  status: EsploraStatus;
  value:  number;   // satoshis
}

export interface EsploraStatus {
  confirmed:     boolean;
  block_height?: number;
  block_hash?:   string;
  block_time?:   number;   // unix seconds
}

export interface EsploraVin {
  txid:        string;
  vout:        number;
  sequence:    number;
  // prevout is populated on full /api/tx/{txid} responses; absent on coinbase inputs
  prevout?:    EsploraVout;
  scriptsig?:  string;      // hex; empty for segwit
  witness?:    string[];    // hex stack items
  is_coinbase: boolean;
}

export interface EsploraVout {
  // scriptpubkey is the canonical source for PSBT witnessUtxo construction —
  // more reliable than re-deriving from scriptpubkey_address for non-standard outputs
  scriptpubkey:          string;    // hex-encoded locking script
  scriptpubkey_type:     string;    // "v0_p2wpkh" | "v0_p2wsh" | "p2pkh" | ...
  scriptpubkey_address?: string;    // absent for OP_RETURN / non-standard
  value:                 number;    // satoshis
}

export interface EsploraTx {
  txid:    string;
  version: number;
  locktime: number;
  vin:     EsploraVin[];
  vout:    EsploraVout[];
  fee:     number;    // satoshis
  size?:   number;
  weight?: number;
  status:  EsploraStatus;
}

// GET /api/v1/fees/recommended — values are sat/vB, no unit conversion needed
export interface EsploraFees {
  fastestFee:  number;
  halfHourFee: number;
  hourFee:     number;
  economyFee:  number;
  minimumFee:  number;
}
