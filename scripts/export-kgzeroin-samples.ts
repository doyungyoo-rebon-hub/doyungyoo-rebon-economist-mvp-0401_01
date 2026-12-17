import fs from "node:fs";
import path from "node:path";
import {
  loadKgZeroinBundle,
  buildProductBConsensusDispersion,
  buildProductCWeightedConsensus,
  recordsToCsv,
  KGZ_SCORING_VERSION,
  KGZ_COPYRIGHT_CLEARANCE,
} from "../src/server/kgZeroinRouter.ts";

function resolveDbFilePath(subPath: string): string {
  return path.resolve(process.cwd(), subPath);
}

const isFullMode = process.argv.includes("--full");
const sampleDir = path.resolve(process.cwd(), "downloads/kgzeroin_samples");
fs.mkdirSync(sampleDir, { recursive: true });

const bundle = loadKgZeroinBundle(resolveDbFilePath);
const sampleA = bundle.productA
  .filter((a) => !a.is_team_account && a.analyst_name !== "[성명 비공개]")
  .slice(0, 10);
const sampleB = buildProductBConsensusDispersion(bundle, { lookbackDays: 90 }).slice(0, 10);
const sampleC = buildProductCWeightedConsensus(bundle, { lookbackDays: 90, halfLifeDays: 45 }).slice(0, 10);

fs.writeFileSync(
  path.join(sampleDir, "product_a_analyst_reliability_sample10.json"),
  JSON.stringify(
    {
      product: "PRODUCT_A_ANALYST_RELIABILITY",
      scoringVersion: KGZ_SCORING_VERSION,
      copyrightClearance: KGZ_COPYRIGHT_CLEARANCE,
      count: sampleA.length,
      records: sampleA,
    },
    null,
    2,
  ),
);
fs.writeFileSync(path.join(sampleDir, "product_a_analyst_reliability_sample10.csv"), recordsToCsv(sampleA));

fs.writeFileSync(
  path.join(sampleDir, "product_b_consensus_dispersion_sample10.json"),
  JSON.stringify(
    {
      product: "PRODUCT_B_CONSENSUS_DISPERSION",
      scoringVersion: KGZ_SCORING_VERSION,
      copyrightClearance: KGZ_COPYRIGHT_CLEARANCE,
      asOfDate: bundle.asOfDate,
      count: sampleB.length,
      records: sampleB,
    },
    null,
    2,
  ),
);
fs.writeFileSync(path.join(sampleDir, "product_b_consensus_dispersion_sample10.csv"), recordsToCsv(sampleB));

fs.writeFileSync(
  path.join(sampleDir, "product_c_weighted_consensus_sample10.json"),
  JSON.stringify(
    {
      product: "PRODUCT_C_PERFORMANCE_WEIGHTED_CONSENSUS",
      scoringVersion: KGZ_SCORING_VERSION,
      copyrightClearance: KGZ_COPYRIGHT_CLEARANCE,
      asOfDate: bundle.asOfDate,
      count: sampleC.length,
      records: sampleC,
    },
    null,
    2,
  ),
);
fs.writeFileSync(path.join(sampleDir, "product_c_weighted_consensus_sample10.csv"), recordsToCsv(sampleC));

let fullExportSummary: Record<string, unknown> | null = null;
if (isFullMode) {
  const fullDir = path.resolve(process.cwd(), "downloads/kgzeroin_exports");
  fs.mkdirSync(fullDir, { recursive: true });

  const fullA = bundle.productA;
  const fullB = buildProductBConsensusDispersion(bundle, { lookbackDays: 365 });
  const fullC = buildProductCWeightedConsensus(bundle, { lookbackDays: 365, halfLifeDays: 45 });

  fs.writeFileSync(
    path.join(fullDir, "product_a_analyst_reliability_full.json"),
    JSON.stringify(
      {
        product: "PRODUCT_A_ANALYST_RELIABILITY",
        scoringVersion: KGZ_SCORING_VERSION,
        copyrightClearance: KGZ_COPYRIGHT_CLEARANCE,
        count: fullA.length,
        records: fullA,
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(path.join(fullDir, "product_a_analyst_reliability_full.csv"), recordsToCsv(fullA));

  fs.writeFileSync(
    path.join(fullDir, "product_b_consensus_dispersion_full.json"),
    JSON.stringify(
      {
        product: "PRODUCT_B_CONSENSUS_DISPERSION",
        scoringVersion: KGZ_SCORING_VERSION,
        copyrightClearance: KGZ_COPYRIGHT_CLEARANCE,
        asOfDate: bundle.asOfDate,
        lookbackDays: 365,
        count: fullB.length,
        records: fullB,
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(path.join(fullDir, "product_b_consensus_dispersion_full.csv"), recordsToCsv(fullB));

  fs.writeFileSync(
    path.join(fullDir, "product_c_weighted_consensus_full.json"),
    JSON.stringify(
      {
        product: "PRODUCT_C_PERFORMANCE_WEIGHTED_CONSENSUS",
        scoringVersion: KGZ_SCORING_VERSION,
        copyrightClearance: KGZ_COPYRIGHT_CLEARANCE,
        asOfDate: bundle.asOfDate,
        lookbackDays: 365,
        halfLifeDays: 45,
        count: fullC.length,
        records: fullC,
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(path.join(fullDir, "product_c_weighted_consensus_full.csv"), recordsToCsv(fullC));

  fullExportSummary = {
    fullDir,
    productAFull: fullA.length,
    productBFull365d: fullB.length,
    productCFull365d: fullC.length,
  };
}

console.log(
  JSON.stringify(
    {
      sampleDir,
      asOfDate: bundle.asOfDate,
      completenessAudit: bundle.completenessAudit,
      sampleCounts: {
        productA: sampleA.length,
        productB: sampleB.length,
        productC: sampleC.length,
      },
      fullExportSummary,
    },
    null,
    2,
  ),
);
