import express from "express";
import type { Request, Response, NextFunction, Router } from "express";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { getCanonicalSector } from "../types.ts";

export interface KgZeroinRouterDeps {
  resolveDbFilePath: (subPath: string) => string;
}

export const KGZ_SCORING_VERSION = "v1.9.2-kgz-1.0";
export const KGZ_COPYRIGHT_CLEARANCE = "DERIVED_QUANT_ONLY_NO_TEXT";

export interface ProductAAnalystReliability {
  analyst_uid: string;
  analyst_name: string;
  broker_name: string;
  canonical_sector: string;
  period_key: string;
  is_team_account: boolean;
  is_transferred: boolean;
  is_resigned: boolean;
  is_award_excluded: boolean;
  career_years: number | null;
  report_count: number;
  total_score: number;
  grade_tier: "S+" | "S" | "A+" | "A" | "B+" | "B";
  reliability_weight: number;
  target_price_accuracy_score: number | null;
  earnings_est_accuracy_score: number | null;
  weighted_avg_error_rate_pct: number | null;
  logic_validity_score: number | null;
  risk_analysis_score: number | null;
  publication_freq_score: number | null;
  market_attention_score: number | null;
  target_hit_rate_pct: number | null;
  avg_target_disparity_pct: number | null;
  data_provenance_tier: "BENCHMARK_CALIBRATED" | "SEEDED_ESTIMATE";
  scoring_version: string;
  lineage_id: string;
  validation_status: "VERIFIED" | "PARTIAL_MOCK_BENCHMARK" | "FLAGGED_REVIEW";
  copyright_clearance: string;
}

export interface ProductBConsensusDispersion {
  stock_code: string;
  stock_name: string;
  canonical_sector: string;
  as_of_date: string;
  lookback_days: number;
  active_report_count: number;
  team_report_excluded_count: number;
  distinct_analyst_count: number;
  distinct_broker_count: number;
  tp_mean: number;
  tp_median: number;
  tp_min: number;
  tp_max: number;
  tp_std_dev: number;
  tp_cv_pct: number;
  ref_current_price_latest: number;
  implied_upside_mean_pct: number;
  implied_upside_median_pct: number;
  implied_upside_spread_pct: number;
  revision_up_count: number;
  revision_down_count: number;
  revision_unchanged_count: number;
  net_revision_ratio: number | null;
  buy_ratio_pct: number | null;
  hold_ratio_pct: number | null;
  sell_ratio_pct: number | null;
  opinion_coverage_pct: number;
  avg_objectivity_score: number | null;
  avg_depth_score: number | null;
  avg_sentiment_score: number | null;
  scoring_version: string;
  lineage_id: string;
  validation_status: "VERIFIED" | "PARTIAL_MISSING_OPINION" | "FLAGGED_REVIEW";
  copyright_clearance: string;
}

export interface ProductCWeightedConsensus {
  stock_code: string;
  stock_name: string;
  canonical_sector: string;
  as_of_date: string;
  half_life_days: number;
  contributing_analyst_count: number;
  top_tier_analyst_count: number;
  naive_target_price: number;
  pw_target_price: number;
  alpha_spread_pct: number;
  ref_current_price_latest: number;
  pw_implied_upside_pct: number;
  naive_implied_upside_pct: number;
  effective_weight_sum: number;
  avg_contributor_reliability_weight: number;
  weighted_sentiment_score: number | null;
  scoring_version: string;
  lineage_id: string;
  validation_status: "VERIFIED" | "PARTIAL_WEIGHT_FALLBACK";
  copyright_clearance: string;
}

interface RawSanitizedReport {
  nid: string;
  stockCode: string;
  stockName: string;
  canonicalSector: string;
  brokerName: string;
  analystName: string;
  analystUid: string;
  isTeamAccount: boolean;
  publishDate: string;
  targetPrice: number;
  currentPrice: number;
  investmentOpinion: string | null;
  depthScore: number | null;
  objectivityScore: number | null;
  sentimentScore: number | null;
}

export interface KgZeroinDatasetBundle {
  loadedAt: string;
  asOfDate: string;
  periodKey: string;
  sourceChecksums: {
    masterDbSha256: string;
    hofDbSha256: string;
    batchFilesCount: number;
    batchCombinedSha256: string;
  };
  completenessAudit: {
    totalUniqueReports: number;
    masterReportsCount: number;
    batchReportsCount: number;
    teamReportsCount: number;
    missingOpinionCount: number;
    missingObjectivityCount: number;
    missingDepthCount: number;
    evalRecordsCount: number;
    duplicateAnalystNameCount: number;
  };
  productA: ProductAAnalystReliability[];
  sanitizedReports: RawSanitizedReport[];
}

const CALIBRATED_OFFICIAL_ANALYSTS = new Set([
  "한유정",
  "박상준",
  "이선화",
  "김인",
  "채민숙",
  "김동원",
  "지인해",
  "신민수",
  "유지웅",
  "정태준",
  "이민희",
  "류제현",
  "신동현",
  "최재호",
  "양지환",
  "김선우",
  "이한결",
  "강성진",
  "전창현",
  "주민우",
  "이지호",
  "이상호",
  "이진호",
  "이안나",
]);

let cachedBundle: KgZeroinDatasetBundle | null = null;

function sha256Short(input: string, len = 16): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex").slice(0, len);
}

function sha256File(filePath: string): string {
  if (!fs.existsSync(filePath)) return "MISSING";
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function normalizeBrokerName(raw: unknown): string {
  const s = String(raw || "").trim();
  if (!s) return "국내증권사";
  if (s === "DB금융투자") return "DB증권";
  if (s === "신한금융투자" || s === "신한투자") return "신한투자증권";
  return s;
}

function normalizeDate(raw: unknown): string {
  const s = String(raw || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{2}\.\d{2}\.\d{2}$/.test(s)) {
    const [yy, mm, dd] = s.split(".");
    return `20${yy}-${mm}-${dd}`;
  }
  const p = s.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(p)) return p;
  return "2026-01-01";
}

function isTeamAuthorName(name: string): boolean {
  return /(리서치팀|기업분석팀|리서치센터|분석팀|공동연구원|팀$|^\[성명 비공개\]$)/.test(name.trim());
}

function makeAnalystUid(name: string, brokerName: string, sector?: string): string {
  const cleanName = name.trim();
  const cleanBroker = normalizeBrokerName(brokerName);
  const seed = cleanName === "[성명 비공개]"
    ? `${cleanName}|${cleanBroker}|${sector || "GEN"}`
    : `${cleanName}|${cleanBroker}`;
  return `ANL_${sha256Short(seed, 12).toUpperCase()}`;
}

function computeGradeTier(score: number): ProductAAnalystReliability["grade_tier"] {
  if (score >= 96) return "S+";
  if (score >= 93) return "S";
  if (score >= 90) return "A+";
  if (score >= 85) return "A";
  if (score >= 80) return "B+";
  return "B";
}

function roundTo(val: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

function toNumOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function parsePctNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const cleaned = String(raw).replace(/%/g, "").trim();
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function computeMedian(sortedAsc: number[]): number {
  if (sortedAsc.length === 0) return 0;
  const mid = Math.floor(sortedAsc.length / 2);
  if (sortedAsc.length % 2 === 1) return sortedAsc[mid];
  return (sortedAsc[mid - 1] + sortedAsc[mid]) / 2;
}

function computeStdDev(values: number[], mean: number): number {
  if (values.length <= 1) return 0;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function daysBetween(laterYmd: string, earlierYmd: string): number {
  const t1 = Date.parse(`${laterYmd}T00:00:00Z`);
  const t2 = Date.parse(`${earlierYmd}T00:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 0;
  return Math.max(0, Math.round((t1 - t2) / 86400000));
}

function addDaysYmd(ymd: string, deltaDays: number): string {
  const t = Date.parse(`${ymd}T00:00:00Z`);
  if (!Number.isFinite(t)) return ymd;
  return new Date(t + deltaDays * 86400000).toISOString().slice(0, 10);
}

function sanitizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let s = String(value).replace(/\r?\n/g, " ");
  // Prevent CSV formula injection in Excel/Sheets
  if (/^[=+\-@\t\r]/.test(s)) {
    // Allow plain negative numbers like -12.4 while neutralizing formulas like -A1, =cmd, +1+1
    if (!/^-\d+(\.\d+)?$/.test(s)) {
      s = `'${s}`;
    }
  }
  if (/[",]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function recordsToCsv(rows: object[]): string {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  const lines = [headers.map((h) => sanitizeCsvCell(h)).join(",")];
  for (const row of rows) {
    const rec = row as Record<string, unknown>;
    lines.push(headers.map((h) => sanitizeCsvCell(rec[h])).join(","));
  }
  return `\uFEFF${lines.join("\n")}\n`;
}

export function loadKgZeroinBundle(resolveDbFilePath: (subPath: string) => string): KgZeroinDatasetBundle {
  if (cachedBundle) return cachedBundle;

  const masterPath = resolveDbFilePath("downloads/database/reports_master_db.json");
  const hofPath = resolveDbFilePath("downloads/database/hall_of_fame_db.json");
  const naverDir = resolveDbFilePath("downloads/naver_pdfs");

  const masterDbSha256 = sha256File(masterPath);
  const hofDbSha256 = sha256File(hofPath);

  const masterRaw: Record<string, unknown>[] = fs.existsSync(masterPath)
    ? JSON.parse(fs.readFileSync(masterPath, "utf-8"))
    : [];

  const hofJson: Record<string, Record<string, unknown>> = fs.existsSync(hofPath)
    ? JSON.parse(fs.readFileSync(hofPath, "utf-8"))
    : {};
  const periodKey = Object.keys(hofJson)[0] || "2025_11_TO_2026_10";
  const hofPeriod = hofJson[periodKey] || {};
  const hofAnalysts = Array.isArray(hofPeriod.allAnalysts)
    ? (hofPeriod.allAnalysts as Record<string, unknown>[])
    : [];

  const batchRaw: Record<string, unknown>[] = [];
  const batchHash = crypto.createHash("sha256");
  let batchFilesCount = 0;
  if (fs.existsSync(naverDir)) {
    for (const sub of fs.readdirSync(naverDir).sort()) {
      const bp = path.join(naverDir, sub, "batch_reports.json");
      if (fs.existsSync(bp)) {
        batchFilesCount++;
        const rawBytes = fs.readFileSync(bp);
        batchHash.update(rawBytes);
        const parsed = JSON.parse(rawBytes.toString("utf-8"));
        if (Array.isArray(parsed)) {
          for (const item of parsed) batchRaw.push(item as Record<string, unknown>);
        }
      }
    }
  }
  const batchCombinedSha256 = batchHash.digest("hex");

  // Physical Allowlist Ingestion: explicitly discard bodyText, paragraphs, aiSummary, pdfUrl, reportUrl
  const reportByNid = new Map<string, RawSanitizedReport>();
  let masterCount = 0;
  let batchCount = 0;

  const ingest = (r: Record<string, unknown>, isMaster: boolean) => {
    const nid = String(r.nid || "").trim();
    if (!nid || reportByNid.has(nid)) return;
    const targetPrice = Number(r.targetPrice || 0);
    const currentPrice = Number(r.currentPrice ?? r.currentPriceAtPublish ?? 0);
    const stockCode = String(r.stockCode || "").trim();
    if (!/^\d{6}$/.test(stockCode) || stockCode === "000000") return;
    if (!(targetPrice > 0) || !(currentPrice > 0)) return;

    const analystName = String(r.analystName || r.analyst || "리서치센터").trim();
    const brokerName = normalizeBrokerName(r.brokerName || r.broker);
    const canonicalSector = getCanonicalSector(r.sector ? String(r.sector) : undefined);
    const publishDate = normalizeDate(r.publishDate || r.writeDate || r.date || r.rawDate);

    if (isMaster) masterCount++;
    else batchCount++;

    reportByNid.set(nid, {
      nid,
      stockCode,
      stockName: String(r.stockName || "미상").trim(),
      canonicalSector,
      brokerName,
      analystName,
      analystUid: makeAnalystUid(analystName, brokerName, canonicalSector),
      isTeamAccount: isTeamAuthorName(analystName),
      publishDate,
      targetPrice: Math.round(targetPrice),
      currentPrice: Math.round(currentPrice),
      investmentOpinion: r.investmentOpinion ? String(r.investmentOpinion).trim().toUpperCase() : null,
      depthScore: toNumOrNull(r.depthScore),
      objectivityScore: toNumOrNull(r.objectivityScore),
      sentimentScore: toNumOrNull(r.sentimentScore),
    });
  };

  for (const r of masterRaw) ingest(r, true);
  for (const r of batchRaw) ingest(r, false);

  const sanitizedReports = Array.from(reportByNid.values()).sort((a, b) =>
    b.publishDate.localeCompare(a.publishDate) || b.nid.localeCompare(a.nid),
  );
  const asOfDate = sanitizedReports[0]?.publishDate || "2026-10-30";

  // Count actual distinct report counts per (analystName, brokerName) from sanitized reports
  const reportCountsByAnalyst = new Map<string, number>();
  for (const r of sanitizedReports) {
    reportCountsByAnalyst.set(r.analystUid, (reportCountsByAnalyst.get(r.analystUid) || 0) + 1);
  }

  const evalNameCounter = new Map<string, number>();
  for (const row of hofAnalysts) {
    const n = String(row.name || "").trim();
    evalNameCounter.set(n, (evalNameCounter.get(n) || 0) + 1);
  }
  const duplicateAnalystNameCount = Array.from(evalNameCounter.values()).filter((c) => c > 1).length;

  const productA: ProductAAnalystReliability[] = hofAnalysts
    .map((row): ProductAAnalystReliability => {
      const analystName = String(row.name || "").trim();
      const brokerName = normalizeBrokerName(row.brokerName || row.broker);
      const canonicalSector = getCanonicalSector(String(row.sector || ""));
      const analystUid = makeAnalystUid(analystName, brokerName, canonicalSector);
      const isTeam = isTeamAuthorName(analystName);
      const totalScore = roundTo(Number(row.totalScore || 0), 2);
      const gradeTier = computeGradeTier(totalScore);
      const reportCount = Number(row.reportCount || reportCountsByAnalyst.get(analystUid) || 0);

      // Reliability weight in [0.10, 1.00]: combines score tier and sample sufficiency
      const scoreComponent = Math.min(1, Math.max(0.05, (totalScore - 60) / 40));
      const sampleConfidence = Math.min(1, Math.max(0.4, reportCount / 15));
      const reliabilityWeight = roundTo(scoreComponent * sampleConfidence, 4);

      const kpi = (row.kpi2026 || {}) as Record<string, unknown>;
      const eval2026 = (row.evaluation2026 || {}) as Record<string, unknown>;
      const wem = (eval2026.weightedEarningsModel || {}) as Record<string, unknown>;

      const isCalibrated = CALIBRATED_OFFICIAL_ANALYSTS.has(analystName);
      const hasMultiSectorDup = (evalNameCounter.get(analystName) || 0) > 1;
      const isFlagged = isTeam || analystName === "[성명 비공개]" || hasMultiSectorDup;

      const lineageInput = `${analystUid}|${periodKey}|${canonicalSector}|${totalScore}|${reportCount}|${KGZ_SCORING_VERSION}`;

      return {
        analyst_uid: analystUid,
        analyst_name: analystName,
        broker_name: brokerName,
        canonical_sector: canonicalSector,
        period_key: periodKey,
        is_team_account: isTeam,
        is_transferred: Array.isArray(row.pastBrokers) && row.pastBrokers.length > 0,
        is_resigned: Boolean(row.isResigned),
        is_award_excluded: Boolean(row.isAwardExcluded),
        career_years: toNumOrNull(row.careerYears),
        report_count: reportCount,
        total_score: totalScore,
        grade_tier: gradeTier,
        reliability_weight: reliabilityWeight,
        target_price_accuracy_score: toNumOrNull(kpi.targetPriceAccuracy),
        earnings_est_accuracy_score: toNumOrNull(kpi.earningsEstAccuracy),
        weighted_avg_error_rate_pct: parsePctNumber(wem.weightedAverageErrorRatePct),
        logic_validity_score: toNumOrNull(kpi.logicValidityScore),
        risk_analysis_score: toNumOrNull(kpi.riskAnalysisScore),
        publication_freq_score: toNumOrNull(kpi.publicationFreqScore),
        market_attention_score:
          toNumOrNull(kpi.snsAndMediaScore) ??
          (toNumOrNull(kpi.snsAttentionScore) !== null && toNumOrNull(kpi.mediaExposureScore) !== null
            ? roundTo(((toNumOrNull(kpi.snsAttentionScore) || 0) + (toNumOrNull(kpi.mediaExposureScore) || 0)) / 2, 1)
            : null),
        target_hit_rate_pct: toNumOrNull(row.hitRate),
        avg_target_disparity_pct: toNumOrNull(row.avgDisparity),
        data_provenance_tier: isCalibrated ? "BENCHMARK_CALIBRATED" : "SEEDED_ESTIMATE",
        scoring_version: KGZ_SCORING_VERSION,
        lineage_id: `LIN_A_${sha256Short(lineageInput, 16).toUpperCase()}`,
        validation_status: isFlagged ? "FLAGGED_REVIEW" : "PARTIAL_MOCK_BENCHMARK",
        copyright_clearance: KGZ_COPYRIGHT_CLEARANCE,
      };
    })
    .sort((a, b) => b.total_score - a.total_score || a.analyst_uid.localeCompare(b.analyst_uid));

  cachedBundle = {
    loadedAt: new Date().toISOString(),
    asOfDate,
    periodKey,
    sourceChecksums: {
      masterDbSha256,
      hofDbSha256,
      batchFilesCount,
      batchCombinedSha256,
    },
    completenessAudit: {
      totalUniqueReports: sanitizedReports.length,
      masterReportsCount: masterCount,
      batchReportsCount: batchCount,
      teamReportsCount: sanitizedReports.filter((r) => r.isTeamAccount).length,
      missingOpinionCount: sanitizedReports.filter((r) => !r.investmentOpinion).length,
      missingObjectivityCount: sanitizedReports.filter((r) => r.objectivityScore === null).length,
      missingDepthCount: sanitizedReports.filter((r) => r.depthScore === null).length,
      evalRecordsCount: productA.length,
      duplicateAnalystNameCount,
    },
    productA,
    sanitizedReports,
  };

  return cachedBundle;
}

export function buildProductBConsensusDispersion(
  bundle: KgZeroinDatasetBundle,
  options: { lookbackDays?: number; stockCode?: string; sector?: string } = {},
): ProductBConsensusDispersion[] {
  const lookbackDays = Math.max(7, Math.min(365, options.lookbackDays || 90));
  const cutoffDate = addDaysYmd(bundle.asOfDate, -lookbackDays);

  // Also precompute historical analyst->stock TP sequence across ALL reports for accurate revisions
  const byStockAll = new Map<string, RawSanitizedReport[]>();
  for (const r of bundle.sanitizedReports) {
    if (options.stockCode && r.stockCode !== options.stockCode) continue;
    if (options.sector && options.sector !== "ALL" && r.canonicalSector !== getCanonicalSector(options.sector)) {
      continue;
    }
    if (!byStockAll.has(r.stockCode)) byStockAll.set(r.stockCode, []);
    byStockAll.get(r.stockCode)!.push(r);
  }

  const results: ProductBConsensusDispersion[] = [];

  for (const [stockCode, allStockReports] of byStockAll.entries()) {
    const windowReports = allStockReports.filter((r) => r.publishDate >= cutoffDate);
    if (windowReports.length === 0) continue;

    const individualReports = windowReports.filter((r) => !r.isTeamAccount);
    const teamExcludedCount = windowReports.length - individualReports.length;
    const activeSet = individualReports.length > 0 ? individualReports : windowReports;

    // Sort newest first
    const sortedNewest = [...activeSet].sort(
      (a, b) => b.publishDate.localeCompare(a.publishDate) || b.nid.localeCompare(a.nid),
    );
    const latestReport = sortedNewest[0];
    const refCurrentPrice = latestReport.currentPrice;

    const targetPrices = activeSet.map((r) => r.targetPrice).sort((a, b) => a - b);
    const tpMean = targetPrices.reduce((acc, v) => acc + v, 0) / targetPrices.length;
    const tpMedian = computeMedian(targetPrices);
    const tpMin = targetPrices[0];
    const tpMax = targetPrices[targetPrices.length - 1];
    const tpStdDev = computeStdDev(targetPrices, tpMean);
    const tpCvPct = tpMean > 0 ? (tpStdDev / tpMean) * 100 : 0;

    const upsides = activeSet.map((r) => ((r.targetPrice - r.currentPrice) / r.currentPrice) * 100).sort((a, b) => a - b);
    const upsideMean = upsides.reduce((acc, v) => acc + v, 0) / upsides.length;
    const upsideMedian = computeMedian(upsides);
    const upsideSpread = upsides[upsides.length - 1] - upsides[0];

    // Revision tracking: compare each window report by same analyst_uid against their immediate previous report
    const byAnalystAsc = new Map<string, RawSanitizedReport[]>();
    for (const r of [...allStockReports].sort((a, b) => a.publishDate.localeCompare(b.publishDate))) {
      if (r.isTeamAccount) continue;
      if (!byAnalystAsc.has(r.analystUid)) byAnalystAsc.set(r.analystUid, []);
      byAnalystAsc.get(r.analystUid)!.push(r);
    }

    let revUp = 0;
    let revDown = 0;
    let revUnchanged = 0;
    for (const seq of byAnalystAsc.values()) {
      for (let i = 1; i < seq.length; i++) {
        if (seq[i].publishDate < cutoffDate) continue;
        if (seq[i].targetPrice > seq[i - 1].targetPrice) revUp++;
        else if (seq[i].targetPrice < seq[i - 1].targetPrice) revDown++;
        else revUnchanged++;
      }
    }
    const totalRevs = revUp + revDown + revUnchanged;
    const netRevisionRatio = totalRevs > 0 ? roundTo((revUp - revDown) / totalRevs, 4) : null;

    // Opinion ratios over records where opinion exists
    const opinionReports = activeSet.filter((r) => r.investmentOpinion !== null);
    const opinionCoveragePct = roundTo((opinionReports.length / activeSet.length) * 100, 1);
    let buyRatioPct: number | null = null;
    let holdRatioPct: number | null = null;
    let sellRatioPct: number | null = null;
    if (opinionReports.length > 0) {
      let buyCnt = 0;
      let holdCnt = 0;
      let sellCnt = 0;
      for (const r of opinionReports) {
        const op = r.investmentOpinion || "";
        if (op.includes("BUY") || op.includes("매수") || op.includes("OUTPERFORM")) buyCnt++;
        else if (op.includes("SELL") || op.includes("매도") || op.includes("UNDERPERFORM")) sellCnt++;
        else holdCnt++;
      }
      buyRatioPct = roundTo((buyCnt / opinionReports.length) * 100, 1);
      holdRatioPct = roundTo((holdCnt / opinionReports.length) * 100, 1);
      sellRatioPct = roundTo((sellCnt / opinionReports.length) * 100, 1);
    }

    const objVals = activeSet.map((r) => r.objectivityScore).filter((v): v is number => v !== null);
    const depthVals = activeSet.map((r) => r.depthScore).filter((v): v is number => v !== null);
    const sentVals = activeSet.map((r) => r.sentimentScore).filter((v): v is number => v !== null);

    const avgObj = objVals.length > 0 ? roundTo(objVals.reduce((a, b) => a + b, 0) / objVals.length, 2) : null;
    const avgDepth = depthVals.length > 0 ? roundTo(depthVals.reduce((a, b) => a + b, 0) / depthVals.length, 2) : null;
    const avgSent = sentVals.length > 0 ? roundTo(sentVals.reduce((a, b) => a + b, 0) / sentVals.length, 3) : null;

    const distinctAnalysts = new Set(activeSet.map((r) => r.analystUid)).size;
    const distinctBrokers = new Set(activeSet.map((r) => r.brokerName)).size;

    const nidSignature = sortedNewest.map((r) => r.nid).join(",");
    const lineageId = `LIN_B_${sha256Short(`${stockCode}|${bundle.asOfDate}|${lookbackDays}|${nidSignature}|${KGZ_SCORING_VERSION}`, 16).toUpperCase()}`;

    results.push({
      stock_code: stockCode,
      stock_name: latestReport.stockName,
      canonical_sector: latestReport.canonicalSector,
      as_of_date: bundle.asOfDate,
      lookback_days: lookbackDays,
      active_report_count: activeSet.length,
      team_report_excluded_count: teamExcludedCount,
      distinct_analyst_count: distinctAnalysts,
      distinct_broker_count: distinctBrokers,
      tp_mean: Math.round(tpMean),
      tp_median: Math.round(tpMedian),
      tp_min: tpMin,
      tp_max: tpMax,
      tp_std_dev: Math.round(tpStdDev),
      tp_cv_pct: roundTo(tpCvPct, 2),
      ref_current_price_latest: refCurrentPrice,
      implied_upside_mean_pct: roundTo(upsideMean, 2),
      implied_upside_median_pct: roundTo(upsideMedian, 2),
      implied_upside_spread_pct: roundTo(upsideSpread, 2),
      revision_up_count: revUp,
      revision_down_count: revDown,
      revision_unchanged_count: revUnchanged,
      net_revision_ratio: netRevisionRatio,
      buy_ratio_pct: buyRatioPct,
      hold_ratio_pct: holdRatioPct,
      sell_ratio_pct: sellRatioPct,
      opinion_coverage_pct: opinionCoveragePct,
      avg_objectivity_score: avgObj,
      avg_depth_score: avgDepth,
      avg_sentiment_score: avgSent,
      scoring_version: KGZ_SCORING_VERSION,
      lineage_id: lineageId,
      validation_status: opinionCoveragePct === 100 ? "VERIFIED" : "PARTIAL_MISSING_OPINION",
      copyright_clearance: KGZ_COPYRIGHT_CLEARANCE,
    });
  }

  return results.sort(
    (a, b) => b.active_report_count - a.active_report_count || b.distinct_analyst_count - a.distinct_analyst_count || a.stock_code.localeCompare(b.stock_code),
  );
}

export function buildProductCWeightedConsensus(
  bundle: KgZeroinDatasetBundle,
  options: { lookbackDays?: number; halfLifeDays?: number; stockCode?: string; sector?: string } = {},
): ProductCWeightedConsensus[] {
  const lookbackDays = Math.max(7, Math.min(365, options.lookbackDays || 90));
  const halfLifeDays = Math.max(7, Math.min(180, options.halfLifeDays || 45));
  const cutoffDate = addDaysYmd(bundle.asOfDate, -lookbackDays);

  const reliabilityByUid = new Map<string, ProductAAnalystReliability>();
  const reliabilityByName = new Map<string, ProductAAnalystReliability>();
  for (const a of bundle.productA) {
    if (!reliabilityByUid.has(a.analyst_uid)) reliabilityByUid.set(a.analyst_uid, a);
    if (!a.is_team_account && !reliabilityByName.has(a.analyst_name)) {
      reliabilityByName.set(a.analyst_name, a);
    }
  }

  // Keep latest report per (stockCode, analystUid) inside window
  const byStock = new Map<string, Map<string, RawSanitizedReport>>();
  for (const r of bundle.sanitizedReports) {
    if (r.isTeamAccount || r.publishDate < cutoffDate) continue;
    if (options.stockCode && r.stockCode !== options.stockCode) continue;
    if (options.sector && options.sector !== "ALL" && r.canonicalSector !== getCanonicalSector(options.sector)) {
      continue;
    }
    if (!byStock.has(r.stockCode)) byStock.set(r.stockCode, new Map());
    const perAnalyst = byStock.get(r.stockCode)!;
    const prev = perAnalyst.get(r.analystUid);
    if (!prev || r.publishDate > prev.publishDate || (r.publishDate === prev.publishDate && r.nid > prev.nid)) {
      perAnalyst.set(r.analystUid, r);
    }
  }

  const results: ProductCWeightedConsensus[] = [];
  const ln2 = Math.log(2);

  for (const [stockCode, perAnalystMap] of byStock.entries()) {
    const latestPerAnalyst = Array.from(perAnalystMap.values()).sort((a, b) =>
      b.publishDate.localeCompare(a.publishDate),
    );
    if (latestPerAnalyst.length === 0) continue;

    const latestStockReport = latestPerAnalyst[0];
    const refPrice = latestStockReport.currentPrice;

    let naiveSum = 0;
    let weightedTpSum = 0;
    let weightSum = 0;
    let reliabilityRawSum = 0;
    let sentWeightedSum = 0;
    let sentWeightSum = 0;
    let topTierCount = 0;
    let usedFallbackWeight = false;

    for (const r of latestPerAnalyst) {
      naiveSum += r.targetPrice;
      const evalRec = reliabilityByUid.get(r.analystUid) || reliabilityByName.get(r.analystName);
      const baseRelWeight = evalRec ? evalRec.reliability_weight : 0.45;
      if (!evalRec) usedFallbackWeight = true;
      if (evalRec && (evalRec.grade_tier === "S+" || evalRec.grade_tier === "S")) {
        topTierCount++;
      }

      const ageDays = daysBetween(bundle.asOfDate, r.publishDate);
      const timeDecay = Math.exp((-ln2 * ageDays) / halfLifeDays);
      const effectiveWeight = baseRelWeight * timeDecay;

      weightedTpSum += r.targetPrice * effectiveWeight;
      weightSum += effectiveWeight;
      reliabilityRawSum += baseRelWeight;

      if (r.sentimentScore !== null) {
        sentWeightedSum += r.sentimentScore * effectiveWeight;
        sentWeightSum += effectiveWeight;
      }
    }

    const n = latestPerAnalyst.length;
    const naiveTp = naiveSum / n;
    const pwTp = weightSum > 0 ? weightedTpSum / weightSum : naiveTp;
    const alphaSpreadPct = naiveTp > 0 ? ((pwTp - naiveTp) / naiveTp) * 100 : 0;
    const pwUpside = refPrice > 0 ? ((pwTp - refPrice) / refPrice) * 100 : 0;
    const naiveUpside = refPrice > 0 ? ((naiveTp - refPrice) / refPrice) * 100 : 0;

    const sig = latestPerAnalyst.map((r) => r.nid).join(",");
    const lineageId = `LIN_C_${sha256Short(`${stockCode}|${bundle.asOfDate}|${halfLifeDays}|${sig}|${KGZ_SCORING_VERSION}`, 16).toUpperCase()}`;

    results.push({
      stock_code: stockCode,
      stock_name: latestStockReport.stockName,
      canonical_sector: latestStockReport.canonicalSector,
      as_of_date: bundle.asOfDate,
      half_life_days: halfLifeDays,
      contributing_analyst_count: n,
      top_tier_analyst_count: topTierCount,
      naive_target_price: Math.round(naiveTp),
      pw_target_price: Math.round(pwTp),
      alpha_spread_pct: roundTo(alphaSpreadPct, 2),
      ref_current_price_latest: refPrice,
      pw_implied_upside_pct: roundTo(pwUpside, 2),
      naive_implied_upside_pct: roundTo(naiveUpside, 2),
      effective_weight_sum: roundTo(weightSum, 4),
      avg_contributor_reliability_weight: roundTo(reliabilityRawSum / n, 4),
      weighted_sentiment_score: sentWeightSum > 0 ? roundTo(sentWeightedSum / sentWeightSum, 3) : null,
      scoring_version: KGZ_SCORING_VERSION,
      lineage_id: lineageId,
      validation_status: usedFallbackWeight ? "PARTIAL_WEIGHT_FALLBACK" : "VERIFIED",
      copyright_clearance: KGZ_COPYRIGHT_CLEARANCE,
    });
  }

  return results.sort(
    (a, b) => b.contributing_analyst_count - a.contributing_analyst_count || Math.abs(b.alpha_spread_pct) - Math.abs(a.alpha_spread_pct),
  );
}

function timingSafeCompareSecrets(provided: string, expected: string): boolean {
  const a = crypto.createHash("sha256").update(provided, "utf8").digest();
  const b = crypto.createHash("sha256").update(expected, "utf8").digest();
  return crypto.timingSafeEqual(a, b);
}

function requireExternalApiKey(req: Request, res: Response, next: NextFunction): void {
  const configuredKey = (process.env.EXTERNAL_API_KEY || "").trim();
  if (!configuredKey) {
    res.status(503).json({
      success: false,
      error: "KG Zeroin B2B API is not enabled: EXTERNAL_API_KEY is not configured.",
    });
    return;
  }

  const headerKey = (req.header("x-api-key") || "").trim();
  const authHeader = (req.header("authorization") || "").trim();
  const bearerKey = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";
  const candidate = headerKey || bearerKey;

  if (!candidate || !timingSafeCompareSecrets(candidate, configuredKey)) {
    res.status(401).json({
      success: false,
      error: "Unauthorized: provide a valid x-api-key or Authorization Bearer token.",
    });
    return;
  }

  next();
}

export function createKgZeroinRouter(deps: KgZeroinRouterDeps): Router {
  const router = express.Router();

  router.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.status(405).json({
        success: false,
        error: "Method Not Allowed: /api/external/kgzeroin endpoints are strictly read-only.",
      });
      return;
    }
    next();
  });

  router.use(requireExternalApiKey);

  router.get("/audit-manifest", (_req, res) => {
    try {
      const bundle = loadKgZeroinBundle(deps.resolveDbFilePath);
      res.json({
        success: true,
        scoringVersion: KGZ_SCORING_VERSION,
        copyrightClearance: KGZ_COPYRIGHT_CLEARANCE,
        loadedAt: bundle.loadedAt,
        asOfDate: bundle.asOfDate,
        periodKey: bundle.periodKey,
        sourceChecksums: bundle.sourceChecksums,
        completenessAudit: bundle.completenessAudit,
        excludedFieldsPolicy: [
          "bodyText",
          "paragraphs",
          "aiSummary",
          "pdfUrl",
          "reportUrl",
          "standardFileName",
          "dataSourceUrl",
        ],
        endpoints: [
          "/api/external/kgzeroin/audit-manifest",
          "/api/external/kgzeroin/product-a/analyst-reliability",
          "/api/external/kgzeroin/product-b/consensus-dispersion",
          "/api/external/kgzeroin/product-c/weighted-consensus",
        ],
      });
    } catch {
      res.status(500).json({ success: false, error: "Failed to build KG Zeroin audit manifest." });
    }
  });

  router.get("/product-a/analyst-reliability", (req, res) => {
    try {
      const bundle = loadKgZeroinBundle(deps.resolveDbFilePath);
      const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
      const limit = Math.max(1, Math.min(500, Number.parseInt(String(req.query.limit || "10"), 10) || 10));
      const sector = String(req.query.sector || "").trim();
      const excludeFlagged = String(req.query.excludeFlagged || "false") === "true";
      const format = String(req.query.format || "json").toLowerCase();

      let items = bundle.productA;
      if (sector && sector !== "ALL") {
        const canonical = getCanonicalSector(sector);
        items = items.filter((a) => a.canonical_sector === canonical);
      }
      if (excludeFlagged) {
        items = items.filter((a) => !a.is_team_account && a.analyst_name !== "[성명 비공개]");
      }
      const totalAvailable = items.length;
      const totalPages = Math.max(1, Math.ceil(totalAvailable / limit));
      const offset = (page - 1) * limit;
      const sliced = items.slice(offset, offset + limit);

      if (format === "csv") {
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", 'attachment; filename="kgzeroin_product_a_analyst_reliability.csv"');
        res.send(recordsToCsv(sliced));
        return;
      }

      res.json({
        success: true,
        product: "PRODUCT_A_ANALYST_RELIABILITY",
        scoringVersion: KGZ_SCORING_VERSION,
        copyrightClearance: KGZ_COPYRIGHT_CLEARANCE,
        page,
        limit,
        totalAvailable,
        totalPages,
        hasNext: page < totalPages,
        count: sliced.length,
        records: sliced,
      });
    } catch {
      res.status(500).json({ success: false, error: "Failed to export Product A dataset." });
    }
  });

  router.get("/product-b/consensus-dispersion", (req, res) => {
    try {
      const bundle = loadKgZeroinBundle(deps.resolveDbFilePath);
      const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
      const limit = Math.max(1, Math.min(500, Number.parseInt(String(req.query.limit || "10"), 10) || 10));
      const lookbackDays = Number.parseInt(String(req.query.windowDays || "90"), 10) || 90;
      const stockCode = String(req.query.stockCode || "").trim();
      const sector = String(req.query.sector || "").trim();
      const format = String(req.query.format || "json").toLowerCase();

      const items = buildProductBConsensusDispersion(bundle, {
        lookbackDays,
        stockCode: stockCode || undefined,
        sector: sector || undefined,
      });
      const totalAvailable = items.length;
      const totalPages = Math.max(1, Math.ceil(totalAvailable / limit));
      const offset = (page - 1) * limit;
      const sliced = items.slice(offset, offset + limit);

      if (format === "csv") {
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", 'attachment; filename="kgzeroin_product_b_consensus_dispersion.csv"');
        res.send(recordsToCsv(sliced));
        return;
      }

      res.json({
        success: true,
        product: "PRODUCT_B_CONSENSUS_DISPERSION",
        scoringVersion: KGZ_SCORING_VERSION,
        copyrightClearance: KGZ_COPYRIGHT_CLEARANCE,
        asOfDate: bundle.asOfDate,
        lookbackDays,
        page,
        limit,
        totalAvailable,
        totalPages,
        hasNext: page < totalPages,
        count: sliced.length,
        records: sliced,
      });
    } catch {
      res.status(500).json({ success: false, error: "Failed to export Product B dataset." });
    }
  });

  router.get("/product-c/weighted-consensus", (req, res) => {
    try {
      const bundle = loadKgZeroinBundle(deps.resolveDbFilePath);
      const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
      const limit = Math.max(1, Math.min(500, Number.parseInt(String(req.query.limit || "10"), 10) || 10));
      const lookbackDays = Number.parseInt(String(req.query.windowDays || "90"), 10) || 90;
      const halfLifeDays = Number.parseInt(String(req.query.halfLifeDays || "45"), 10) || 45;
      const stockCode = String(req.query.stockCode || "").trim();
      const sector = String(req.query.sector || "").trim();
      const format = String(req.query.format || "json").toLowerCase();

      const items = buildProductCWeightedConsensus(bundle, {
        lookbackDays,
        halfLifeDays,
        stockCode: stockCode || undefined,
        sector: sector || undefined,
      });
      const totalAvailable = items.length;
      const totalPages = Math.max(1, Math.ceil(totalAvailable / limit));
      const offset = (page - 1) * limit;
      const sliced = items.slice(offset, offset + limit);

      if (format === "csv") {
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", 'attachment; filename="kgzeroin_product_c_weighted_consensus.csv"');
        res.send(recordsToCsv(sliced));
        return;
      }

      res.json({
        success: true,
        product: "PRODUCT_C_PERFORMANCE_WEIGHTED_CONSENSUS",
        scoringVersion: KGZ_SCORING_VERSION,
        copyrightClearance: KGZ_COPYRIGHT_CLEARANCE,
        asOfDate: bundle.asOfDate,
        lookbackDays,
        halfLifeDays,
        page,
        limit,
        totalAvailable,
        totalPages,
        hasNext: page < totalPages,
        count: sliced.length,
        records: sliced,
      });
    } catch {
      res.status(500).json({ success: false, error: "Failed to export Product C dataset." });
    }
  });

  return router;
}
