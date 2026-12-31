#!/usr/bin/env bun
// Build the SLSA-lite provenance record for the supply-chain gate.
//
// Replaces the inline Python heredoc that used to live in supply-chain.yml:
// the estate is Bun-only, so the gate's own provenance step runs on Bun too.
// Reads the OSV scan report (osv-report.json) and the lockfiles passed as
// arguments, checks the commit/repo/digest invariants, writes provenance.json
// and prints the record.
//
// Usage: bun scripts/supply-chain-provenance.ts <lockfile> [<lockfile> …]

const lockfiles = Bun.argv.slice(2);
const repo = (process.env.GITHUB_REPOSITORY ?? "").split("/").pop() ?? "";
const commit = process.env.GITHUB_SHA ?? "";
const scannerVersion = process.env.OSV_SCANNER_VERSION ?? "";
const scannerSha = process.env.OSV_SHA ?? "";

if (lockfiles.length === 0) {
  console.error("provenance: no lockfiles given");
  process.exit(1);
}
for (const [name, value] of [
  ["GITHUB_REPOSITORY", repo],
  ["GITHUB_SHA", commit],
  ["OSV_SCANNER_VERSION", scannerVersion],
  ["OSV_SHA", scannerSha],
] as const) {
  if (value.length === 0) {
    console.error(`provenance: ${name} is not set`);
    process.exit(1);
  }
}

async function digest(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  hasher.update(await Bun.file(path).bytes());
  return `sha256:${hasher.digest("hex")}`;
}

const inputs: Record<string, string> = {};
for (const lockfile of lockfiles) {
  inputs[lockfile] = await digest(lockfile);
}

type OsvReport = {
  results?: { packages?: { vulnerabilities?: unknown[] }[] }[];
};
const report = JSON.parse(await Bun.file("osv-report.json").text()) as OsvReport;
const reported = (report.results ?? []).reduce(
  (total, result) =>
    total + (result.packages ?? []).reduce((packageTotal, pkg) => packageTotal + (pkg.vulnerabilities ?? []).length, 0),
  0,
);

const record = {
  schema: "slsa-lite/v1",
  repo,
  commit,
  buildType: "https://foodshare.club/slsa-lite/ci-gate",
  invocation: { configSource: "GitHub Actions", environment: repo },
  resolvedDependencies: { lockfiles: inputs },
  toolchain: {
    "osv-scanner": scannerVersion,
    "osv-scanner-sha256": scannerSha,
  },
  scan: { "vulnerabilities-reported": reported },
  generatedAt: new Date().toISOString(),
};

// SLSA-lite invariants: commit binding + input digests must hold.
if (record.commit !== commit) {
  console.error("provenance: commit binding failed");
  process.exit(1);
}
if (record.repo !== repo) {
  console.error("provenance: repo binding failed");
  process.exit(1);
}
for (const [lockfile, recorded] of Object.entries(inputs)) {
  if ((await digest(lockfile)) !== recorded) {
    console.error(`provenance: digest mismatch for ${lockfile}`);
    process.exit(1);
  }
}

await Bun.write("provenance.json", `${JSON.stringify(record, null, 2)}\n`);
console.log(JSON.stringify(record, null, 2));

// A module, so top-level await is allowed and the declarations stay out of
// the global scope shared by the other scripts in this directory.
export {};
