import express from "express";
import type { Request, Response, NextFunction, Router } from "express";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { getCanonicalSector } from "../types.ts";

export interface ExternalRouterDeps {
  resolveDbFilePath: (subPath: string) => string;
}

interface NormalizedExternalReport {
  nid: string;
  sourceRecordId: string | null;
  sourceDataset: "master_db" | "batch_db";
  stockCode: string;
  stockName: string;
  sector: string;
  rawSector: string | null;
  reportTitle: string;
  brokerName: string;
  analystName: string;
  analystTitle: string | null;
  writerRaw: string | null;
  publishDate: string;
  targetMonth: string;
  targetPrice: number | null;
  currentPriceAtPublish: number | null;
  investmentOpinion: string | null;
  hits: number;
  downloads: number;
  depthScore: number | null;
  objectivityScore: number | null;
  sentimentScore: number | null;
  aiSummary: string | null;
  bodyText: string | null;
  paragraphs: string[] | null;
  hasPdf: boolean;
  pdfSecured: boolean;
  attachmentStatus: string | null;
  standardFileName: string | null;
  naverOriginalUrl: string;
  dataSourceUrl: string | null;
  dataSourceCategory: string | null;
  contentHash: string | null;
  metaSource: string | null;
  collectedAt: string | null;
}

interface NormalizedExternalAnalyst {
  analystName: string;
  brokerName: string;
  primarySector: string | null;
  careerYears: number | null;
  isRookie: boolean;
  isTransferred: boolean;
  pastBrokers: string[];
  isMasterRoster: boolean;
  isHofEvaluated: boolean;
  isResigned: boolean;
  isAwardExcluded: boolean;
  awardExclusionReason: string | null;
  avatarUrl: string | null;
}

interface CachedDatasets {
  loadedAt: string;
  reports: NormalizedExternalReport[];
  reportsByNid: Map<string, NormalizedExternalReport>;
  evalPeriodKey: string;
  evalMeta: Record<string, unknown>;
  evaluations: Record<string, unknown>[];
  analysts: NormalizedExternalAnalyst[];
  counts: {
    masterRaw: number;
    batchRaw: number;
    uniqueReports: number;
    evaluations: number;
    roster: number;
    uniqueAnalysts: number;
  };
}

let cachedDatasets: CachedDatasets | null = null;

function normalizeBrokerNameExt(raw: unknown): string {
  const s = String(raw || "").trim();
  if (!s) return "국내증권사";
  if (s === "DB금융투자") return "DB증권";
  if (s === "신한금융투자" || s === "신한투자") return "신한투자증권";
  return s;
}

function normalizeDateExt(raw: unknown): string {
  const s = String(raw || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{2}\.\d{2}\.\d{2}$/.test(s)) {
    const [yy, mm, dd] = s.split(".");
    return `20${yy}-${mm}-${dd}`;
  }
  const prefix = s.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(prefix)) return prefix;
  return "2026-01-01";
}

function toPositiveIntOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Math.round(Number(raw));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function toNumberOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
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
      error: "External read-only API is not enabled: EXTERNAL_API_KEY is not configured.",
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

function loadDatasets(resolveDbFilePath: (subPath: string) => string): CachedDatasets {
  if (cachedDatasets) return cachedDatasets;

  const masterPath = resolveDbFilePath("downloads/database/reports_master_db.json");
  const hofPath = resolveDbFilePath("downloads/database/hall_of_fame_db.json");
  const rosterPath = resolveDbFilePath("downloads/final_master_roster.json");
  const naverDir = resolveDbFilePath("downloads/naver_pdfs");

  const masterRaw: Record<string, unknown>[] = fs.existsSync(masterPath)
    ? JSON.parse(fs.readFileSync(masterPath, "utf-8"))
    : [];

  const hofJson: Record<string, Record<string, unknown>> = fs.existsSync(hofPath)
    ? JSON.parse(fs.readFileSync(hofPath, "utf-8"))
    : {};
  const evalPeriodKey = Object.keys(hofJson)[0] || "2025_11_TO_2026_10";
  const hofPeriod = hofJson[evalPeriodKey] || {};
  const hofAnalysts = Array.isArray(hofPeriod.allAnalysts)
    ? (hofPeriod.allAnalysts as Record<string, unknown>[])
    : [];

  const rosterRaw: Record<string, Record<string, unknown>> = fs.existsSync(rosterPath)
    ? JSON.parse(fs.readFileSync(rosterPath, "utf-8"))
    : {};

  const batchRaw: Record<string, unknown>[] = [];
  if (fs.existsSync(naverDir)) {
    for (const sub of fs.readdirSync(naverDir).sort()) {
      const bp = path.join(naverDir, sub, "batch_reports.json");
      if (fs.existsSync(bp)) {
        const parsed = JSON.parse(fs.readFileSync(bp, "utf-8"));
        if (Array.isArray(parsed)) {
          for (const item of parsed) batchRaw.push(item as Record<string, unknown>);
        }
      }
    }
  }

  const analystMap = new Map<string, NormalizedExternalAnalyst>();
  const ensureAnalyst = (name: string, rawBroker: string): NormalizedExternalAnalyst => {
    const analystName = String(name || "리서치센터").trim().slice(0, 64);
    const brokerName = normalizeBrokerNameExt(rawBroker).slice(0, 64);
    const key = `${analystName}___${brokerName}`;
    let found = analystMap.get(key);
    if (!found) {
      found = {
        analystName,
        brokerName,
        primarySector: null,
        careerYears: null,
        isRookie: false,
        isTransferred: false,
        pastBrokers: [],
        isMasterRoster: false,
        isHofEvaluated: false,
        isResigned: false,
        isAwardExcluded: false,
        awardExclusionReason: null,
        avatarUrl: null,
      };
      analystMap.set(key, found);
    }
    return found;
  };

  for (const [name, info] of Object.entries(rosterRaw)) {
    const a = ensureAnalyst(name, String(info?.broker || ""));
    a.isMasterRoster = true;
    a.primarySector = info?.sector ? getCanonicalSector(String(info.sector)) : a.primarySector;
    a.isTransferred = Boolean(info?.isTransferred);
    if (Array.isArray(info?.pastBrokers)) {
      a.pastBrokers = Array.from(
        new Set([...a.pastBrokers, ...info.pastBrokers.map((b) => normalizeBrokerNameExt(b))]),
      );
    }
  }

  const evaluations: Record<string, unknown>[] = [];
  for (const row of hofAnalysts) {
    const analystName = String(row.name || "").trim();
    const brokerName = normalizeBrokerNameExt(row.brokerName || row.broker);
    const sector = getCanonicalSector(String(row.sector || ""));
    const a = ensureAnalyst(analystName, brokerName);
    a.isHofEvaluated = true;
    a.primarySector = a.primarySector || sector;
    if (typeof row.careerYears === "number") a.careerYears = row.careerYears;
    a.isRookie = a.isRookie || Boolean(row.isRookie);
    a.isResigned = a.isResigned || Boolean(row.isResigned);
    a.isAwardExcluded = a.isAwardExcluded || Boolean(row.isAwardExcluded);
    a.awardExclusionReason = a.awardExclusionReason || (row.awardExclusionReason ? String(row.awardExclusionReason) : null);
    a.avatarUrl = a.avatarUrl || (row.avatarUrl ? String(row.avatarUrl) : null);
    if (Array.isArray(row.pastBrokers) && row.pastBrokers.length > 0) {
      a.isTransferred = true;
      a.pastBrokers = Array.from(
        new Set([...a.pastBrokers, ...row.pastBrokers.map((b) => normalizeBrokerNameExt(b))]),
      );
    }

    evaluations.push({
      sourceEvalId: String(row.id || `${evalPeriodKey}_${analystName}_${brokerName}_${sector}`),
      periodKey: evalPeriodKey,
      analystName,
      brokerName,
      sector,
      rank: typeof row.rank === "number" ? row.rank : null,
      sectorRankLabel: row.sectorRank ? String(row.sectorRank) : null,
      totalScore: toNumberOrNull(row.totalScore) ?? 0,
      hitRate: toNumberOrNull(row.hitRate),
      baseHitRate: toNumberOrNull(row.baseHitRate),
      returnRate: toNumberOrNull(row.returnRate),
      baseReturn: toNumberOrNull(row.baseReturn),
      avgDisparity: toNumberOrNull(row.avgDisparity),
      avgDepthScore: toNumberOrNull(row.avgDepthScore),
      contrarianScore: toNumberOrNull(row.contrarianScore),
      reportCount: Number(row.reportCount || 0),
      totalHits: Number(row.totalHits || 0),
      totalDownloads: Number(row.totalDownloads || 0),
      salesPipelineAmount: toNumberOrNull(row.salesPipelineAmount),
      salesPipelineEok: toNumberOrNull(row.salesPipelineAmountEok),
      latestPublishDate: row.latestPublishDate ? normalizeDateExt(row.latestPublishDate) : null,
      isResigned: Boolean(row.isResigned),
      isAwardExcluded: Boolean(row.isAwardExcluded),
      isTarget24: Boolean(row.isTarget24),
      isSectorChampion: Boolean(row.isSectorChampion),
      isAwardWinner: Boolean(row.isAwardWinner),
      awardEligibilityText: row.awardEligibilityText ? String(row.awardEligibilityText) : null,
      awardExclusionReason: row.awardExclusionReason ? String(row.awardExclusionReason) : null,
      awardSuccessionNote: row.awardSuccessionNote ? String(row.awardSuccessionNote) : null,
      kpiScores: row.kpi2026 || {},
      weightedEarningsModel:
        (row.evaluation2026 as Record<string, unknown> | undefined)?.weightedEarningsModel || {},
      normalizedMetrics: row.normalizedMetrics || {},
      brokerCounts: row.brokerCounts || {},
      sectorCounts: row.sectorCounts || {},
      stocksList: Array.isArray(row.stocksList) ? row.stocksList : [],
      keyReport: row.keyReport || null,
      evaluatedAt: hofPeriod.evaluatedAt ? String(hofPeriod.evaluatedAt) : null,
    });
  }

  const reportsByNid = new Map<string, NormalizedExternalReport>();
  const addReport = (r: Record<string, unknown>, sourceDataset: "master_db" | "batch_db") => {
    const nid = String(r.nid || "").trim();
    if (!nid || reportsByNid.has(nid)) return;

    const analystName = String(r.analystName || r.analyst || "리서치센터").trim().slice(0, 64);
    const brokerName = normalizeBrokerNameExt(r.brokerName || r.broker).slice(0, 64);
    ensureAnalyst(analystName, brokerName);

    const rawSector = r.sector ? String(r.sector).trim() : null;
    const sector = getCanonicalSector(rawSector || undefined);
    const publishDate = normalizeDateExt(r.publishDate || r.writeDate || r.date || r.rawDate);
    const targetMonth = String(r.targetMonth || r.month || publishDate.slice(0, 7)).slice(0, 7);
    const reportTitle = String(r.reportTitle || r.title || `${r.stockName || ""} 분석 리포트`).trim();

    reportsByNid.set(nid, {
      nid,
      sourceRecordId: r.id ? String(r.id) : null,
      sourceDataset,
      stockCode: String(r.stockCode || "000000").trim(),
      stockName: String(r.stockName || "미상").trim(),
      sector,
      rawSector,
      reportTitle,
      brokerName,
      analystName,
      analystTitle: r.analystTitle ? String(r.analystTitle) : null,
      writerRaw: r.writer ? String(r.writer) : null,
      publishDate,
      targetMonth,
      targetPrice: toPositiveIntOrNull(r.targetPrice),
      currentPriceAtPublish: toPositiveIntOrNull(r.currentPrice ?? r.currentPriceAtPublish),
      investmentOpinion: r.investmentOpinion ? String(r.investmentOpinion) : null,
      hits: Number(r.hits || 0),
      downloads: Number(r.downloads || 0),
      depthScore: toNumberOrNull(r.depthScore),
      objectivityScore: toNumberOrNull(r.objectivityScore),
      sentimentScore: toNumberOrNull(r.sentimentScore),
      aiSummary: r.aiSummary ? String(r.aiSummary) : null,
      bodyText: r.bodyText ? String(r.bodyText) : null,
      paragraphs: Array.isArray(r.paragraphs) ? (r.paragraphs as string[]) : null,
      hasPdf: Boolean(r.hasPdf ?? r.pdfSecured ?? false),
      pdfSecured: Boolean(r.pdfSecured ?? r.hasPdf ?? false),
      attachmentStatus:
        r.attachment_status || r.pdfStatus ? String(r.attachment_status || r.pdfStatus) : null,
      standardFileName:
        r.standardFileName || r.fileName ? String(r.standardFileName || r.fileName) : null,
      naverOriginalUrl: `https://finance.naver.com/research/company_read.naver?nid=${encodeURIComponent(nid)}`,
      dataSourceUrl: r.dataSourceUrl ? String(r.dataSourceUrl) : null,
      dataSourceCategory: r.dataSourceCategory ? String(r.dataSourceCategory) : null,
      contentHash: r.contentHash ? String(r.contentHash) : null,
      metaSource: r.metaSource ? String(r.metaSource) : null,
      collectedAt: r.collectedAt
        ? String(r.collectedAt)
        : r.lastUpdatedAt
          ? String(r.lastUpdatedAt)
          : r.firstSavedAt
            ? String(r.firstSavedAt)
            : null,
    });
  };

  for (const r of masterRaw) addReport(r, "master_db");
  for (const r of batchRaw) addReport(r, "batch_db");

  const reports = Array.from(reportsByNid.values()).sort((a, b) =>
    b.publishDate.localeCompare(a.publishDate) || b.nid.localeCompare(a.nid),
  );

  cachedDatasets = {
    loadedAt: new Date().toISOString(),
    reports,
    reportsByNid,
    evalPeriodKey,
    evalMeta: {
      periodKey: evalPeriodKey,
      periodTitle: hofPeriod.periodTitle || null,
      startMonth: hofPeriod.startMonth || null,
      endMonth: hofPeriod.endMonth || null,
      evaluatedAt: hofPeriod.evaluatedAt || null,
      grandPrizeWinner: hofPeriod.grandPrizeWinner || null,
      methodology: hofPeriod.methodology || null,
    },
    evaluations,
    analysts: Array.from(analystMap.values()),
    counts: {
      masterRaw: masterRaw.length,
      batchRaw: batchRaw.length,
      uniqueReports: reports.length,
      evaluations: evaluations.length,
      roster: Object.keys(rosterRaw).length,
      uniqueAnalysts: analystMap.size,
    },
  };

  return cachedDatasets;
}

export function createExternalApiRouter(deps: ExternalRouterDeps): Router {
  const router = express.Router();

  // Strictly read-only: reject mutations on external namespace
  router.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.status(405).json({
        success: false,
        error: "Method Not Allowed: /api/external endpoints are strictly read-only.",
      });
      return;
    }
    next();
  });

  router.use(requireExternalApiKey);

  router.get("/health", (_req, res) => {
    try {
      const ds = loadDatasets(deps.resolveDbFilePath);
      res.json({
        success: true,
        status: "ok",
        readOnly: true,
        loadedAt: ds.loadedAt,
        counts: ds.counts,
        endpoints: [
          "/api/external/health",
          "/api/external/reports",
          "/api/external/reports/:nid",
          "/api/external/analysts",
          "/api/external/evaluations",
          "/api/external/migration-kit",
        ],
      });
    } catch {
      res.status(500).json({ success: false, error: "Failed to load external datasets." });
    }
  });

  router.get("/reports", (req, res) => {
    try {
      const ds = loadDatasets(deps.resolveDbFilePath);
      const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
      const limitRaw = Number.parseInt(String(req.query.limit || "100"), 10) || 100;
      const limit = Math.max(1, Math.min(500, limitRaw));
      const month = String(req.query.month || "").trim();
      const from = String(req.query.from || req.query.startDate || "").trim();
      const to = String(req.query.to || req.query.endDate || "").trim();
      const broker = String(req.query.broker || "").trim();
      const sector = String(req.query.sector || "").trim();
      const stock = String(req.query.stock || "").trim();
      const analyst = String(req.query.analyst || "").trim();
      const q = String(req.query.q || req.query.search || "").trim().toLowerCase();
      const includeBody = String(req.query.includeBody ?? "true") !== "false";

      let filtered = ds.reports;
      if (month && month !== "ALL") {
        filtered = filtered.filter((r) => r.targetMonth === month || r.publishDate.startsWith(month));
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(from)) {
        filtered = filtered.filter((r) => r.publishDate >= from);
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
        filtered = filtered.filter((r) => r.publishDate <= to);
      }
      if (broker && broker !== "ALL") {
        const normBroker = normalizeBrokerNameExt(broker);
        filtered = filtered.filter((r) => r.brokerName === normBroker);
      }
      if (sector && sector !== "ALL") {
        const normSector = getCanonicalSector(sector);
        filtered = filtered.filter((r) => r.sector === sector || r.sector === normSector);
      }
      if (stock && stock !== "ALL") {
        filtered = filtered.filter((r) => r.stockCode === stock || r.stockName === stock);
      }
      if (analyst) {
        filtered = filtered.filter((r) => r.analystName === analyst);
      }
      if (q) {
        filtered = filtered.filter(
          (r) =>
            r.reportTitle.toLowerCase().includes(q) ||
            r.stockName.toLowerCase().includes(q) ||
            r.stockCode.includes(q) ||
            r.analystName.toLowerCase().includes(q) ||
            r.brokerName.toLowerCase().includes(q),
        );
      }

      const totalCount = filtered.length;
      const totalPages = Math.max(1, Math.ceil(totalCount / limit));
      const offset = (page - 1) * limit;
      const items = filtered.slice(offset, offset + limit).map((r) => {
        if (includeBody) return r;
        const { bodyText: _b, paragraphs: _p, ...rest } = r;
        return rest;
      });

      res.json({
        success: true,
        page,
        limit,
        totalCount,
        totalPages,
        count: items.length,
        hasNext: page < totalPages,
        reports: items,
      });
    } catch {
      res.status(500).json({ success: false, error: "Failed to query external reports." });
    }
  });

  router.get("/reports/:nid", (req, res) => {
    try {
      const ds = loadDatasets(deps.resolveDbFilePath);
      const nid = String(req.params.nid || "").trim();
      const found = ds.reportsByNid.get(nid);
      if (!found) {
        res.status(404).json({ success: false, error: "Report not found." });
        return;
      }
      res.json({ success: true, report: found });
    } catch {
      res.status(500).json({ success: false, error: "Failed to load report." });
    }
  });

  router.get("/analysts", (req, res) => {
    try {
      const ds = loadDatasets(deps.resolveDbFilePath);
      const broker = String(req.query.broker || "").trim();
      const sector = String(req.query.sector || "").trim();
      const onlyEvaluated = String(req.query.onlyEvaluated || "") === "true";

      let items = ds.analysts;
      if (broker && broker !== "ALL") {
        const normBroker = normalizeBrokerNameExt(broker);
        items = items.filter((a) => a.brokerName === normBroker);
      }
      if (sector && sector !== "ALL") {
        items = items.filter((a) => a.primarySector === sector);
      }
      if (onlyEvaluated) {
        items = items.filter((a) => a.isHofEvaluated);
      }

      res.json({
        success: true,
        totalCount: items.length,
        analysts: items,
      });
    } catch {
      res.status(500).json({ success: false, error: "Failed to load external analysts." });
    }
  });

  router.get("/evaluations", (req, res) => {
    try {
      const ds = loadDatasets(deps.resolveDbFilePath);
      const broker = String(req.query.broker || "").trim();
      const sector = String(req.query.sector || "").trim();
      const name = String(req.query.name || "").trim();
      const page = Math.max(1, Number.parseInt(String(req.query.page || "1"), 10) || 1);
      const limitRaw = Number.parseInt(String(req.query.limit || "500"), 10) || 500;
      const limit = Math.max(1, Math.min(500, limitRaw));

      let items = ds.evaluations;
      if (broker && broker !== "ALL") {
        const normBroker = normalizeBrokerNameExt(broker);
        items = items.filter((e) => e.brokerName === normBroker);
      }
      if (sector && sector !== "ALL") {
        items = items.filter((e) => e.sector === sector);
      }
      if (name) {
        items = items.filter((e) => String(e.analystName || "").includes(name));
      }

      const totalCount = items.length;
      const totalPages = Math.max(1, Math.ceil(totalCount / limit));
      const offset = (page - 1) * limit;
      const paged = items.slice(offset, offset + limit);

      res.json({
        success: true,
        meta: ds.evalMeta,
        page,
        limit,
        totalCount,
        totalPages,
        count: paged.length,
        evaluations: paged,
      });
    } catch {
      res.status(500).json({ success: false, error: "Failed to load external evaluations." });
    }
  });

  router.get("/migration-kit", (_req, res) => {
    try {
      const downloadsDir = path.resolve(process.cwd(), "downloads");
      const zipPath = path.resolve(downloadsDir, "rebon_insight_migration_kit.zip");
      if (!zipPath.startsWith(downloadsDir + path.sep) || !fs.existsSync(zipPath)) {
        res.status(404).json({ success: false, error: "Migration kit archive not found." });
        return;
      }
      res.setHeader("Content-Type", "application/zip");
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="rebon_insight_migration_kit.zip"',
      );
      res.sendFile(zipPath);
    } catch {
      res.status(500).json({ success: false, error: "Failed to stream migration kit." });
    }
  });

  return router;
}
