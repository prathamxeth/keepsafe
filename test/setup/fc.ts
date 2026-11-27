import fc from 'fast-check';

// At least 100 runs per property; FC_RUNS can raise it but never lower it.
const numRuns = Math.max(100, Number(process.env.FC_RUNS ?? 100) || 100);

// Reproduce a failure with: FC_SEED=<seed> FC_PATH=<path> vitest --run
const envSeed = process.env.FC_SEED;
const seed =
  envSeed !== undefined && envSeed !== '' && Number.isInteger(Number(envSeed))
    ? Number(envSeed)
    : Math.floor(Math.random() * 0x100000000);

const path = process.env.FC_PATH;

fc.configureGlobal({ numRuns, seed, ...(path ? { path } : {}) });

console.log(`[fast-check] seed=${seed}`);
