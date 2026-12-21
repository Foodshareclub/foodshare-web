/**
 * Property-based test harness.
 *
 * Wraps `fast-check` so that a failing property reports the shrunk
 * counterexample, its seed and its shrink path. Set
 * `FOODSHARE_RECORD_COUNTEREXAMPLE=1` to append the shrunk counterexample to
 * `property-counterexamples.json`; every later run replays the stored
 * counterexamples first, so a bug that was found once stays found.
 */

import * as fc from "fast-check";

export interface StoredCounterexample {
  property: string;
  seed: number;
  path: string;
  shrinks: number;
  counterexample: unknown;
}

interface CounterexampleCorpus {
  counterexamples: StoredCounterexample[];
}

const CORPUS_FILE = `${import.meta.dir}/property-counterexamples.json`;

export async function readCounterexampleCorpus(): Promise<CounterexampleCorpus> {
  const file = Bun.file(CORPUS_FILE);
  if (!(await file.exists())) return { counterexamples: [] };

  try {
    const parsed: unknown = await file.json();
    if (parsed && typeof parsed === "object" && Array.isArray((parsed as CounterexampleCorpus).counterexamples)) {
      return parsed as CounterexampleCorpus;
    }
  } catch {
    // A corrupt corpus is treated as empty; the caller rewrites it on record.
  }

  return { counterexamples: [] };
}

async function writeCounterexampleCorpus(corpus: CounterexampleCorpus): Promise<void> {
  await Bun.write(CORPUS_FILE, `${JSON.stringify(corpus, null, 2)}\n`);
}

export interface PropertyOptions {
  /** Stable name used to scope stored counterexamples. */
  name: string;
  /** Number of generated runs per property. Defaults to 200. */
  numRuns?: number;
}

export async function assertProperty<Ts>(property: fc.IProperty<Ts>, options: PropertyOptions): Promise<void> {
  const corpus = await readCounterexampleCorpus();
  const stored = corpus.counterexamples
    .filter((entry) => entry.property === options.name)
    .map((entry) => entry.counterexample as Ts);

  const details = fc.check(property, {
    numRuns: options.numRuns ?? 200,
    examples: stored,
  });

  if (!details.failed) return;

  if (details.interrupted) {
    throw new Error(`Property "${options.name}" was interrupted after ${details.numRuns} runs.`);
  }

  const hasCounterexample = details.counterexample !== null && details.counterexamplePath !== null;

  if (hasCounterexample && process.env.FOODSHARE_RECORD_COUNTEREXAMPLE === "1") {
    const next: StoredCounterexample = {
      property: options.name,
      seed: details.seed,
      path: details.counterexamplePath,
      shrinks: details.numShrinks,
      counterexample: details.counterexample,
    };
    const duplicate = corpus.counterexamples.some(
      (entry) =>
        entry.property === next.property &&
        JSON.stringify(entry.counterexample) === JSON.stringify(next.counterexample),
    );
    if (!duplicate) {
      corpus.counterexamples.push(next);
      await writeCounterexampleCorpus(corpus);
    }
  }

  const replay =
    details.counterexamplePath !== null ? ` Replay: seed=${details.seed} path=${details.counterexamplePath}.` : "";
  const recordHint =
    hasCounterexample && process.env.FOODSHARE_RECORD_COUNTEREXAMPLE !== "1"
      ? " Run with FOODSHARE_RECORD_COUNTEREXAMPLE=1 to store the shrunk counterexample."
      : "";

  throw new Error(
    `Property "${options.name}" failed after ${details.numRuns} runs (${details.numShrinks} shrinks).${replay}${recordHint}\nCounterexample: ${JSON.stringify(details.counterexample)}`,
  );
}
