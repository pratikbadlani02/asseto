'use strict';

/*
 * On-chain settlement layer (proof-of-concept).
 *
 * When CHAIN_ENABLED=true and a treasury key + RPC are configured, a "send"
 * is mirrored as a REAL ERC-20 USDC transfer on Base Sepolia (an L2 testnet).
 * The resulting transaction hash is stored alongside the database transaction
 * and surfaced in the UI as a BaseScan link — turning the app's "crypto-native"
 * claim into something verifiable on a public ledger.
 *
 * When disabled (the default), every function degrades to a no-op and the app
 * behaves exactly as the original simulated ledger. This keeps custody of real
 * keys strictly opt-in: nothing touches a chain unless you configure it.
 *
 * Custody model: a single shared treasury wallet signs every transfer. This is
 * the v0 shortcut — a production build would issue one smart-contract wallet
 * per user and never hold raw keys in env. See the README sketch.
 */

let ethers = null;
try {
  ethers = require('ethers');
} catch (_) {
  /* ethers is optional; chain features simply stay off if it's absent. */
}

const ENABLED = process.env.CHAIN_ENABLED === 'true';
const RPC_URL = process.env.CHAIN_RPC_URL || '';
const TREASURY_KEY = process.env.CHAIN_TREASURY_KEY || '';
// Circle's official testnet USDC on Base Sepolia (6 decimals).
const USDC_ADDRESS =
  process.env.CHAIN_USDC_ADDRESS || '0x036CbD53842c5426634e7929541eC2318f3dCF7e';
const EXPLORER = (process.env.CHAIN_EXPLORER || 'https://sepolia.basescan.org').replace(/\/+$/, '');
// Fallback destination when a recipient has no on-chain address of its own.
const DEMO_SINK = process.env.CHAIN_DEMO_SINK || '0x000000000000000000000000000000000000dEaD';
// Optional: mirror a fixed tiny amount on-chain regardless of the UI amount, so
// a single faucet top-up can demo many sends. Value is in cents. 0 = exact mirror.
const FIXED_CENTS = parseInt(process.env.CHAIN_DEMO_FIXED_CENTS || '0', 10) || 0;

const USDC_ABI = [
  'function transfer(address to, uint256 amount) returns (bool)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address owner) view returns (uint256)',
];

function isEnabled() {
  return ENABLED && !!ethers && !!RPC_URL && !!TREASURY_KEY;
}

function explorerTxUrl(hash) {
  return hash ? `${EXPLORER}/tx/${hash}` : null;
}

/* Normalize a recipient address (or the demo sink) to a checksummed address. */
function resolveAddress(recipientAddress) {
  if (!ethers) return null;
  const addr = recipientAddress || DEMO_SINK;
  if (!addr || !ethers.isAddress(addr)) return null;
  return ethers.getAddress(addr);
}

let _usdc = null;
function usdcContract() {
  if (!_usdc) {
    const provider = new ethers.JsonRpcProvider(RPC_URL);
    const wallet = new ethers.Wallet(TREASURY_KEY, provider);
    _usdc = new ethers.Contract(USDC_ADDRESS, USDC_ABI, wallet);
  }
  return _usdc;
}

/*
 * Mirror `amountCents` of USDC to `recipientAddress` on-chain.
 * USDC has 6 decimals, so 1 cent (1/100 USD) = 10^4 base units (1/1e6 USD).
 * Returns { txHash, explorerUrl } once the transfer is broadcast (still pending
 * confirmation, but already a real, inspectable transaction). Throws on failure
 * — callers treat that as non-fatal and keep the ledger entry without a hash.
 */
async function sendUsdc(recipientAddress, amountCents) {
  if (!isEnabled()) return null;
  const to = resolveAddress(recipientAddress);
  if (!to) throw new Error('No valid on-chain address for recipient');
  const cents = FIXED_CENTS > 0 ? FIXED_CENTS : amountCents;
  const baseUnits = BigInt(cents) * 10000n;
  const tx = await usdcContract().transfer(to, baseUnits);
  return { txHash: tx.hash, explorerUrl: explorerTxUrl(tx.hash) };
}

module.exports = { isEnabled, sendUsdc, explorerTxUrl, resolveAddress };
