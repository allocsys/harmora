/**
 * Replays everyone's stored ratings to see how well the scoring predicts them,
 * and optionally looks for better taste weights.
 *
 *   DATABASE_URL=postgres://... pnpm evaluate
 *   DATABASE_URL=postgres://... pnpm evaluate --tune
 *
 * Read-only. Prints totals only: no user ids, names or songs.
 */
import pg from "pg";
import { WEIGHTS, evaluateScoring, tuneWeights } from "../packages/core/src/index.ts";
import type { EvaluationReport, EvaluationUser, Metrics } from "../packages/core/src/index.ts";
import { PostgresUserStore } from "../packages/storage/src/index.ts";

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl === "") {
  console.error("Set DATABASE_URL to the Postgres database to read.");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
try {
  const store = new PostgresUserStore(pool);
  const { rows } = await pool.query("SELECT user_id FROM harmora_users");
  const users: EvaluationUser[] = [];
  for (const row of rows as { user_id: string }[]) {
    const profile = await store.getProfile(row.user_id);
    if (profile === undefined) continue;
    users.push({ profile, ratings: await store.listRatings(row.user_id) });
  }
  const ratings = users.reduce((sum, u) => sum + u.ratings.length, 0);
  console.log(`${users.length} listeners, ${ratings} ratings`);

  const fmt = (n: number | undefined) => (n === undefined ? "n/a" : n.toFixed(3));
  const line = (name: string, m: Metrics) =>
    `${name.padEnd(10)} ${String(m.predictions).padStart(5)} predicted (${m.liked} liked, ${m.disliked} disliked)  AUC ${fmt(m.auc)}  rank correlation ${fmt(m.correlation)}`;
  const show = (title: string, report: EvaluationReport) => {
    console.log(`\n${title}`);
    console.log(line("all", report));
    for (const [group, metrics] of Object.entries(report.byGroup)) console.log(line(group, metrics));
  };

  show("Current weights", evaluateScoring(users));
  console.log("\nAUC: how often a liked song (4-5) scored above a disliked one (1-2). 0.5 is a coin flip.");

  if (process.argv.includes("--tune")) {
    const result = tuneWeights(users);
    show("Picking weights (earlier 70% of each timeline): before", result.train.before);
    show("Picking weights: after", result.train.after);
    show("Check on the later 30%: before", result.check.before);
    show("Check on the later 30%: after", result.check.after);
    if (result.changes.length === 0) console.log("\nNo change found that beats the current weights.");
    for (const { weight, from, to } of result.changes) console.log(`\n${weight}: ${from} -> ${to}`);
    console.log(
      result.adopt
        ? "\nThe later ratings agree. Consider these in WEIGHTS (packages/core/src/scoring.ts)."
        : "\nNot enough evidence to change WEIGHTS: the check is too small or did not improve.",
    );
  } else {
    console.log(`\nWEIGHTS now: ${JSON.stringify({ ...WEIGHTS, source: undefined })}`);
  }
} finally {
  await pool.end();
}
