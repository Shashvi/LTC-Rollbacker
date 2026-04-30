import type { BlockbookTx, BlockbookUtxo, BlockbookXpubUtxo } from '../models/blockbook.models';
import type { EsploraUtxo, EsploraTx } from '../models/esplora.models';
import type { DerivedAddress, PendingTx, TxInput, TxOutput, Utxo } from '../models/wallet.models';

// BIP 125: RBF is signaled when sequence < 0xFFFFFFFE
const RBF_THRESHOLD = 0xfffffffe;

// ─── UTXO parsing ─────────────────────────────────────────────────────────────

/**
 * Converts raw Blockbook UTXOs for a single address into domain Utxo objects.
 * `derivedAddr` supplies the path needed for signing later.
 */
export function parseUtxos(
  raw:         BlockbookUtxo[],
  derivedAddr: DerivedAddress,
): Utxo[] {
  return raw.map(u => ({
    txid:      u.txid,
    vout:      u.vout,
    valueSat:  parseInt(u.value, 10),
    address:   derivedAddr.address,
    path:      derivedAddr.path,
    confirmed: u.confirmations > 0,
  }));
}

/**
 * Parses UTXOs returned from /api/v2/utxo/{xpub}.
 * Each UTXO carries an `address` field; we look up the full derivation path
 * from the local addressMap. Addresses outside our current lookahead window
 * are collected in `unknownAddresses` so the caller can expand the window.
 */
export function parseXpubUtxos(
  raw:        BlockbookXpubUtxo[],
  addressMap: ReadonlyMap<string, DerivedAddress>,
): { utxos: Utxo[]; unknownAddresses: string[] } {
  const utxos: Utxo[] = [];
  const unknownAddresses: string[] = [];

  for (const u of raw) {
    const derived = addressMap.get(u.address);
    if (!derived) {
      unknownAddresses.push(u.address);
      continue;
    }
    utxos.push({
      txid:      u.txid,
      vout:      u.vout,
      valueSat:  parseInt(u.value, 10),
      address:   derived.address,
      path:      derived.path,
      confirmed: u.confirmations > 0,
    });
  }

  return { utxos, unknownAddresses };
}

// ─── Pending TX parsing ───────────────────────────────────────────────────────

/**
 * Parses a single Blockbook transaction into a PendingTx domain object.
 * `ownAddresses` is a Set of all addresses controlled by the wallet — used to
 * compute net value (positive = receive, negative = send).
 */
export function parsePendingTx(
  tx:           BlockbookTx,
  ownAddresses: ReadonlySet<string>,
): PendingTx {
  const inputs: TxInput[] = tx.vin.map(v => ({
    txid:     v.txid     ?? '',
    vout:     v.vout     ?? 0,
    sequence: v.sequence ?? 0xffffffff,
    address:  v.addresses?.[0],
    // Blockbook provides value on vin when verbose — required for RBF UTXO reconstruction
    valueSat: v.value != null ? parseInt(v.value, 10) : undefined,
  }));

  const outputs: TxOutput[] = tx.vout.map(v => ({
    address:  v.addresses[0] ?? 'OP_RETURN',
    valueSat: parseInt(v.value, 10),
  }));

  // RBF: any input with sequence < 0xFFFFFFFE signals opt-in RBF (BIP 125)
  const rbfEnabled = inputs.some(i => i.sequence < RBF_THRESHOLD);

  // Net value from wallet's perspective:
  //   + outputs received by own addresses
  //   − inputs spent from own addresses (via vin.value when Blockbook provides it)
  const receivedSat = outputs
    .filter(o => ownAddresses.has(o.address))
    .reduce((s, o) => s + o.valueSat, 0);

  const spentSat = tx.vin
    .filter(v => v.addresses?.some(a => ownAddresses.has(a)))
    .reduce((s, v) => s + parseInt(v.value ?? '0', 10), 0);

  const netValueSat = receivedSat - spentSat;

  return {
    txid:       tx.txid,
    feeSat:     parseInt(tx.fees, 10),
    valueSat:   netValueSat,
    inputs,
    outputs,
    timestamp:  tx.blockTime != null ? tx.blockTime * 1000 : Date.now(),
    rbfEnabled,
    status:     'pending',
  };
}

/**
 * Filters a list of Blockbook transactions to mempool-only (confirmations === 0)
 * and converts them to domain PendingTx objects. Deduplicates by txid.
 */
export function extractPendingTxs(
  txs:          BlockbookTx[],
  ownAddresses: ReadonlySet<string>,
): PendingTx[] {
  const seen = new Set<string>();
  const result: PendingTx[] = [];

  for (const tx of txs) {
    if (tx.confirmations !== 0) continue;
    if (seen.has(tx.txid))     continue;
    seen.add(tx.txid);
    result.push(parsePendingTx(tx, ownAddresses));
  }

  return result;
}

// ─── Esplora parsers ──────────────────────────────────────────────────────────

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

// ─── UTXO deduplication ────────────────────────────────────────────────────────

/**
 * Merges UTXO arrays from multiple address fetches, deduplicating by txid+vout.
 */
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
