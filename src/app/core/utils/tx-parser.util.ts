import type { EsploraUtxo, EsploraTx, EsploraVout } from '../models/esplora.models';
import type { DerivedAddress, PendingTx, TxInput, TxOutput, Utxo } from '../models/wallet.models';

// BIP 125: RBF is signaled when sequence < 0xFFFFFFFE
const RBF_THRESHOLD = 0xfffffffe;

// ─── UTXO parsing ─────────────────────────────────────────────────────────────

export function parseEsploraUtxos(
  raw:         EsploraUtxo[],
  derivedAddr: DerivedAddress,
): Utxo[] {
  return raw.map(u => ({
    txid:      u.txid,
    vout:      u.vout,
    valueSat:  u.value,
    address:   derivedAddr.address,
    path:      derivedAddr.path,
    confirmed: u.status.confirmed,
  }));
}

// ─── Transaction parsing ──────────────────────────────────────────────────────

export function parseEsploraTx(
  tx:           EsploraTx,
  ownAddresses: ReadonlySet<string>,
): PendingTx {
  const inputs: TxInput[] = tx.vin.map(v => ({
    txid:     v.txid,
    vout:     v.vout,
    sequence: v.sequence,
    address:  v.prevout?.scriptpubkey_address,
    valueSat: v.prevout?.value,
  }));

  const outputs: TxOutput[] = tx.vout.map(v => ({
    address:  v.scriptpubkey_address ?? 'OP_RETURN',
    valueSat: v.value,
  }));

  const rbfEnabled = inputs.some(i => i.sequence < RBF_THRESHOLD);

  const receivedSat = outputs
    .filter(o => ownAddresses.has(o.address))
    .reduce((s, o) => s + o.valueSat, 0);

  const spentSat = tx.vin
    .filter(v => v.prevout?.scriptpubkey_address && ownAddresses.has(v.prevout.scriptpubkey_address))
    .reduce((s, v) => s + (v.prevout?.value ?? 0), 0);

  return {
    txid:       tx.txid,
    feeSat:     tx.fee,
    valueSat:   receivedSat - spentSat,
    inputs,
    outputs,
    timestamp:  tx.status.block_time != null ? tx.status.block_time * 1000 : Date.now(),
    rbfEnabled,
    status:     'pending',
  };
}

// Deduplicates and maps a raw Esplora tx array to PendingTx domain objects.
// The /api/address/{addr}/txs/mempool endpoint already filters to unconfirmed only.
export function extractEsploraPendingTxs(
  txs:          EsploraTx[],
  ownAddresses: ReadonlySet<string>,
): PendingTx[] {
  const seen   = new Set<string>();
  const result: PendingTx[] = [];
  for (const tx of txs) {
    if (seen.has(tx.txid)) continue;
    seen.add(tx.txid);
    result.push(parseEsploraTx(tx, ownAddresses));
  }
  return result;
}

// ─── PSBT input reconstruction ────────────────────────────────────────────────

// Shape expected by bitcoinjs-lib Psbt.addInput({ witnessUtxo })
export interface EsploraWitnessInput {
  txid:        string;
  vout:        number;
  sequence:    number;
  witnessUtxo: {
    script: Buffer;   // decoded from prevout.scriptpubkey
    value:  number;   // satoshis
  };
  prevout: EsploraVout;  // retained for downstream inspection
}

/**
 * Maps a fetched EsploraTx to ready-to-use PSBT input descriptors.
 *
 * Using prevout.scriptpubkey directly is canonical: it avoids re-deriving the
 * locking script from an address string (which would silently break for any
 * output type the wallet doesn't recognise, e.g. P2TR or non-standard scripts).
 *
 * Coinbase inputs and inputs without prevout data are skipped — they cannot be
 * used as PSBT spending inputs.
 */
export function mapEsploraTxToWitnessInputs(tx: EsploraTx): EsploraWitnessInput[] {
  const result: EsploraWitnessInput[] = [];
  for (const v of tx.vin) {
    if (v.is_coinbase || !v.prevout) continue;
    result.push({
      txid:     v.txid,
      vout:     v.vout,
      sequence: v.sequence,
      witnessUtxo: {
        script: Buffer.from(v.prevout.scriptpubkey, 'hex'),
        value:  v.prevout.value,
      },
      prevout: v.prevout,
    });
  }
  return result;
}

// ─── UTXO deduplication ───────────────────────────────────────────────────────

export function mergeUtxos(batches: Utxo[][]): Utxo[] {
  const map = new Map<string, Utxo>();
  for (const batch of batches) {
    for (const utxo of batch) {
      const key = `${utxo.txid}:${utxo.vout}`;
      if (!map.has(key)) map.set(key, utxo);
    }
  }
  return [...map.values()];
}
