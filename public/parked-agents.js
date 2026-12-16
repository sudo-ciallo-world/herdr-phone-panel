export const isParkedAgent = harness => /^parked-(codex|claude|omp|agy)$/.test(harness ?? '');
export const baseAgent = harness => isParkedAgent(harness) ? harness.slice(7) : harness;
