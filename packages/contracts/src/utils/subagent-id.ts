const FNV_OFFSET_64 = 0xcbf2_9ce4_8422_2325n;
const FNV_PRIME_64 = 0x0000_0100_0000_01b3n;
const MASK_64 = 0xffff_ffff_ffff_ffffn;

function fnv1a64(input: string): bigint {
  let hash = FNV_OFFSET_64;
  const bytes = new TextEncoder().encode(input);
  for (const b of bytes) {
    // biome-ignore lint/suspicious/noBitwiseOperators: FNV-1a requires XOR + mask
    hash = (hash ^ BigInt(b)) & MASK_64;
    // biome-ignore lint/suspicious/noBitwiseOperators: FNV-1a requires AND mask to stay 64-bit
    hash = (hash * FNV_PRIME_64) & MASK_64;
  }
  return hash;
}

export function deriveSubagentId(
  parentSessionId: string,
  toolCallId: string,
  index: number
): string {
  const hash = fnv1a64(`${parentSessionId}|${toolCallId}|${index}`);
  return `sub_${hash.toString(16).padStart(16, "0")}`;
}
