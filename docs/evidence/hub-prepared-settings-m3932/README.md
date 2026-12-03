# Hub prepared settings reads

The three remaining settings SELECTs used `db.prepare` for every read, even though the existing helper already caches readonly statements by SQL and connection. With nonzero member/web address heads, fresh authority checks reach those operation-body reads repeatedly. This change routes only those three queries through the unchanged helper. SQL still executes and parsed results are never cached.

Open [report.html](report.html) for the complete measured acceptance, phase durations, memory evidence and limitations. [measurements.json](measurements.json) contains all20 primary round totals, summary statistics, per-phase counts, profile hashes and soak bounds. [controls.json](controls.json) identifies the three baseline assertion reversals and seven independent mutants. [source-binding.json](source-binding.json) binds source and tests.

Validation:48 tests pass in the three changed test files using Vitest `--maxWorkers=2`. On base source,3 assertion reds and45 retained passes. The project-native compiler checked source plus those tests with GOMAXPROCS=2 and exited0. The performance runner used a full mounted Hub with synthetic directory/member traffic; profile and prepare counters were a separate excluded run.

Measured mean gross CPU savings:33.3% with one subscriber,26.4% with three (five sends each). These sequential synthetic runs do not establish a live capacity number or a100ms budget. The memory-only soak passed100 exact send/finals and1000 separate SQL settings transitions; it is not1000 sealed settings saves or the illustrative10000-send design plan.

Every row/floor/path/currentness/epoch/binding/sticky check remains. New callers use get/all, never iterate. The existing64-statement cap overflows to fresh execution, and owning teardown/remount clears it. No value memo, LRU, TTL, migration or authority reuse. Rollback by reverting this PR.
