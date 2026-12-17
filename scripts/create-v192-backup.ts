import AdmZip from 'adm-zip';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { loadKgZeroinBundle, KGZ_SCORING_VERSION } from '../src/server/kgZeroinRouter.ts';

const rootDir = process.cwd();
const backupsDir = path.join(rootDir, 'downloads', 'backups');
fs.mkdirSync(backupsDir, { recursive: true });

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function countJsonRecords(filePath: string): number {
  const data = readJsonSafe<any>(filePath, null);
  if (Array.isArray(data)) return data.length;
  if (data && Array.isArray(data.records)) return data.records.length;
  if (data && typeof data === 'object') return Object.keys(data).length;
  return 0;
}

const bundle = loadKgZeroinBundle((subPath: string) => path.resolve(rootDir, subPath));
const zip = new AdmZip();

// 1. Source, scripts, public, api, app, fonts directories
const codeDirs = ['src', 'scripts', 'public', 'api', 'app', 'fonts'];
for (const dirName of codeDirs) {
  const dirPath = path.join(rootDir, dirName);
  if (fs.existsSync(dirPath) && fs.statSync(dirPath).isDirectory()) {
    zip.addLocalFolder(dirPath, dirName);
  }
}

// 2. Root configuration & documentation files (explicitly excluding .env / secrets / build outputs)
const rootFiles = [
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'vite.config.ts',
  'server.ts',
  'index.html',
  'metadata.json',
  '.env.example',
  '.gcloudignore',
  '.dockerignore',
  'vercel.json',
  'favicon.ico',
  'firebase-applet-config.json',
  'firestore.rules',
  'AI_2026_EVALUATION_METHODOLOGY_ARTICLE_DRAFT.md',
  'DATA_INTEGRITY_AND_GEMINI_PROMPT_GUIDE.md',
  'LOCAL_SERVER_MIGRATION_GUIDE.md',
  'SYSTEM_RECOVERY_POLICY_v1.8.3.md',
  'SYSTEM_RECOVERY_POLICY_v1.9.0.md',
  'SYSTEM_RECOVERY_POLICY_v1.9.1.md',
];

for (const f of rootFiles) {
  const fp = path.join(rootDir, f);
  if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
    zip.addLocalFile(fp, '');
  }
}

// 3. Clean downloads/database (exclude .bak files)
const dbDir = path.join(rootDir, 'downloads', 'database');
if (fs.existsSync(dbDir)) {
  for (const f of fs.readdirSync(dbDir).sort()) {
    if (f.includes('.bak.') || f.endsWith('.log')) continue;
    const fp = path.join(dbDir, f);
    if (fs.statSync(fp).isFile()) {
      zip.addLocalFile(fp, 'downloads/database');
    }
  }
}

// 4. Verified batch reports
const naverDir = path.join(rootDir, 'downloads', 'naver_pdfs');
if (fs.existsSync(naverDir)) {
  for (const sub of fs.readdirSync(naverDir).sort()) {
    const bp = path.join(naverDir, sub, 'batch_reports.json');
    if (fs.existsSync(bp) && fs.statSync(bp).isFile()) {
      zip.addLocalFile(bp, `downloads/naver_pdfs/${sub}`);
    }
  }
}

// 5. Rosters, migration kit, and KG Zeroin B2B sample/full exports
const downloadFiles = [
  'extracted_roster.json',
  'final_master_roster.json',
  'rebon_insight_migration_kit.zip',
  'AI_2026_Analyst_Awards_Article_Draft.md',
  'AI_2026_Analyst_Awards_Article_Draft.doc',
  'Rebon_B2B_Data_Value_Master_Table.md',
  'Rebon_B2B_Data_Value_Master_Table.doc',
];
for (const f of downloadFiles) {
  const fp = path.join(rootDir, 'downloads', f);
  if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
    zip.addLocalFile(fp, 'downloads');
  }
}

for (const sub of ['kgzeroin_samples', 'kgzeroin_exports']) {
  const subDir = path.join(rootDir, 'downloads', sub);
  if (fs.existsSync(subDir) && fs.statSync(subDir).isDirectory()) {
    zip.addLocalFolder(subDir, `downloads/${sub}`);
  }
}

// 6. Verified dataset counts from KG Zeroin bundle + roster
const hofRaw = readJsonSafe<any>(path.join(rootDir, 'downloads', 'database', 'hall_of_fame_db.json'), {});
const hofPeriod = hofRaw?.['2025_11_TO_2026_10'] || Object.values(hofRaw || {})[0] || {};
const hofTop20Count = Array.isArray(hofPeriod?.top20) ? hofPeriod.top20.length : 0;
const rosterRaw = readJsonSafe<any>(path.join(rootDir, 'downloads', 'final_master_roster.json'), {});
const masterRosterCount = Array.isArray(rosterRaw) ? rosterRaw.length : Object.keys(rosterRaw || {}).length;
const kgzProductACount = countJsonRecords(path.join(rootDir, 'downloads', 'kgzeroin_exports', 'product_a_analyst_reliability_full.json'));
const kgzProductBCount = countJsonRecords(path.join(rootDir, 'downloads', 'kgzeroin_exports', 'product_b_consensus_dispersion_full.json'));
const kgzProductCCount = countJsonRecords(path.join(rootDir, 'downloads', 'kgzeroin_exports', 'product_c_weighted_consensus_full.json'));

const createdAt = new Date().toISOString();
const zipFileName = 'analyst_report_eval_v1.9.2_backup.zip';
const zipPath = path.join(backupsDir, zipFileName);
const manifestPath = path.join(backupsDir, 'VERSION_1.9.2_MANIFEST.json');

const baseManifest = {
  version: 'VERSION 1.9.2',
  releaseDate: '2026-12-16',
  createdAt,
  scoringVersion: KGZ_SCORING_VERSION,
  asOfDate: bundle.asOfDate,
  archiveFile: `downloads/backups/${zipFileName}`,
  excludedSensitiveOrTransient: [
    '.env',
    '.env.local',
    'node_modules/',
    'dist/',
    '.git/',
    '.aistudio/',
    'backups/',
    'downloads/backups/',
    '*.log',
  ],
  sourceChecksums: bundle.sourceChecksums,
  datasetMetrics: {
    uniqueVerifiedReports: bundle.completenessAudit.totalUniqueReports,
    masterReportsCount: bundle.completenessAudit.masterReportsCount,
    batchReportsCount: bundle.completenessAudit.batchReportsCount,
    evaluatedAnalystsCount: bundle.completenessAudit.evalRecordsCount,
    hallOfFameTop20Count: hofTop20Count,
    masterRosterCount,
    kgZeroinExports: {
      productA_AnalystReliability: kgzProductACount,
      productB_ConsensusDispersion: kgzProductBCount,
      productC_WeightedConsensus: kgzProductCCount,
    },
  },
  fileCount: zip.getEntries().length + 1,
};

const manifestContent = JSON.stringify(baseManifest, null, 2);
zip.addFile('VERSION_1.9.2_MANIFEST.json', Buffer.from(manifestContent, 'utf8'));

zip.writeZip(zipPath);

const zipBuffer = fs.readFileSync(zipPath);
const zipSha256 = crypto.createHash('sha256').update(zipBuffer).digest('hex');
const finalManifest = {
  ...baseManifest,
  fileCount: zip.getEntries().length,
  zipSizeBytes: zipBuffer.length,
  zipSizeMB: Number((zipBuffer.length / (1024 * 1024)).toFixed(2)),
  zipSha256,
};

fs.writeFileSync(manifestPath, JSON.stringify(finalManifest, null, 2), 'utf8');

console.log(`Created ${zipPath}`);
console.log(`Files: ${finalManifest.fileCount}, Size: ${finalManifest.zipSizeMB} MB (${finalManifest.zipSizeBytes} bytes)`);
console.log(`SHA-256: ${zipSha256}`);
console.log(
  `Reports: ${bundle.completenessAudit.totalUniqueReports} (master=${bundle.completenessAudit.masterReportsCount}, batch=${bundle.completenessAudit.batchReportsCount}), Evals: ${bundle.completenessAudit.evalRecordsCount}, KGZeroin B2B: A=${kgzProductACount}, B=${kgzProductBCount}, C=${kgzProductCCount}`
);
