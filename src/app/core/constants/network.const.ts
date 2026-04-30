import type { Network } from 'bitcoinjs-lib';

// BIP84 derivation path base — coin type 2 is Litecoin mainnet
export const LTC_BIP84_PATH = "m/84'/2'/0'" as const;

// RBF sequence — 0xFFFFFFFD signals opt-in RBF per BIP 125
export const RBF_SEQUENCE = 0xfffffffd as const;

// Default fee multipliers for RBF replacement transactions
export const RBF_CANCEL_MULTIPLIER = 3 as const;
export const RBF_BUMP_MULTIPLIER   = 2 as const;

export const LITECOIN: Network = {
  messagePrefix: '\x19Litecoin Signed Message\n',
  bech32:        'ltc',
  bip32: {
    public:  0x019da462,
    private: 0x019d9cfe,
  },
  pubKeyHash: 0x30,
  scriptHash: 0x32,
  wif:        0xb0,
};

// Blockbook REST nodes — kept for reference / future use but not used for active polling.
export const LTC_BLOCKBOOK_ENDPOINTS: readonly string[] = [
  'https://ltc1.trezor.io',
  'https://ltc2.trezor.io',
];

// Esplora (mempool.space-compatible) endpoint for LTC mainnet.
// litecoinspace.org is a community-run mempool.space fork; no API key required.
export const LTC_ESPLORA_ENDPOINTS: readonly string[] = [
  'https://litecoinspace.org',
];

// Electrum endpoint kept for broadcasting (most nodes accept it)
export const LTC_ELECTRUM_BROADCAST = 'https://electrum.ltc.xurious.com' as const;

// LTC block time ≈ 2.5 min. Fee estimation targets (blocks):
export const FEE_BLOCKS_FAST   = 1  as const;
export const FEE_BLOCKS_MEDIUM = 3  as const;
export const FEE_BLOCKS_SLOW   = 6  as const;

export const DUST_THRESHOLD_SAT  = 546 as const;
export const SATS_PER_LTC        = 100_000_000 as const;

// Address scan lookahead per chain (gap limit)
export const GAP_LIMIT = 20 as const;
