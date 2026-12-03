export const INVALID_TXID_WARNING =
  'Invalid Transaction Hash ID. Submitting incorrect information, such as a wallet address instead of a transaction hash, may result in account restrictions. Please enter the correct transaction hash ID.';

export interface TxValidationResult {
  valid: boolean;
  normalized: string;
  isWalletAddress: boolean;
  error?: string;
}

/**
 * Checks whether an input string matches a known cryptocurrency wallet address format.
 */
export const isWalletAddressFormat = (value: string, knownWalletAddress?: string): boolean => {
  const trimmed = value.trim();
  if (!trimmed) return false;

  if (knownWalletAddress && trimmed.toLowerCase() === knownWalletAddress.trim().toLowerCase()) {
    return true;
  }

  // Explorer address URL
  if (/\/address\/|address=/i.test(trimmed)) {
    return true;
  }

  // EVM / BEP20 / ERC20 / Polygon wallet address (0x + 40 hex chars, or bare 40 hex chars)
  if (/^0x[a-fA-F0-9]{40}$/.test(trimmed) || /^[a-fA-F0-9]{40}$/.test(trimmed)) {
    return true;
  }

  // TRON / TRC20 wallet address (starts with T, 34 Base58 chars)
  if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(trimmed)) {
    return true;
  }

  // Bitcoin Legacy (1..., 3...) or Bech32 (bc1...)
  if (/^[13][a-km-zA-HJ-NP-Z1-9]{25,34}$/.test(trimmed) || /^bc1[ac-hj-np-z02-9]{11,71}$/i.test(trimmed)) {
    return true;
  }

  // Litecoin / Dogecoin / Ripple / TON / Solana public wallet address formats
  if (
    /^[LM][a-km-zA-HJ-NP-Z1-9]{26,33}$/.test(trimmed) ||
    /^D[5-9A-HJ-NP-U][1-9A-HJ-NP-Za-km-z]{32}$/.test(trimmed) ||
    /^r[0-9a-zA-Z]{24,34}$/.test(trimmed) ||
    /^(EQ|UQ)[A-Za-z0-9_-]{46}$/.test(trimmed) ||
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(trimmed)
  ) {
    return true;
  }

  return false;
};

/**
 * Validates that a user-submitted Transaction Hash ID (TxID) is a genuine
 * blockchain transaction hash (e.g. 0x + 64 hex chars for BEP20/EVM or 64 hex chars)
 * and NOT a wallet address or malformed text.
 */
export const validateTransactionHash = (
  rawInput: string,
  knownWalletAddress?: string
): TxValidationResult => {
  const normalized = (rawInput || '').trim();

  if (!normalized) {
    return {
      valid: false,
      normalized,
      isWalletAddress: false,
      error: 'Please enter your BEP20 Transaction Hash (TxID) to initiate blockchain verification.',
    };
  }

  // Explicitly reject any wallet address format
  if (isWalletAddressFormat(normalized, knownWalletAddress)) {
    return {
      valid: false,
      normalized,
      isWalletAddress: true,
      error: INVALID_TXID_WARNING,
    };
  }

  // Valid transaction hash: 0x + 64 hex chars (BEP20/ERC20) OR 64 hex chars (TRON/BTC/hex TxID)
  const isHexTxHash = /^0x[a-fA-F0-9]{64}$/.test(normalized) || /^[a-fA-F0-9]{64}$/.test(normalized);
  if (!isHexTxHash) {
    return {
      valid: false,
      normalized,
      isWalletAddress: false,
      error: INVALID_TXID_WARNING,
    };
  }

  // Reject degenerate all-same-character hex strings (e.g. 0x0000... or ffff...)
  const hexBody = normalized.startsWith('0x') || normalized.startsWith('0X')
    ? normalized.slice(2)
    : normalized;
  if (/^([a-fA-F0-9])\1{63}$/.test(hexBody)) {
    return {
      valid: false,
      normalized,
      isWalletAddress: false,
      error: INVALID_TXID_WARNING,
    };
  }

  return {
    valid: true,
    normalized,
    isWalletAddress: false,
  };
};
