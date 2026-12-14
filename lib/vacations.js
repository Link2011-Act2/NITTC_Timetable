import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { parseStrictJson } from './strict-json.js';
import { carriedPeriods, continuousSpring, includePrevious, mergeSpring, normalizeVacation, sourceKey, vacationNames, vacationYear } from '../web/vacation-policy.js';
import { revisionMatches } from './revision.js';

export const vacationAssetName = 'vacations.json';
export const vacationManifestName = 'vacations.manifest.json';
export const vacationTagPrefix = 'vacations-';
const ajv = new Ajv2020({ strict: true });
addFormats(ajv);
const validator = name => ajv.compile(JSON.parse(readFileSync(new URL('../schema/' + name, import.meta.url), 'utf8')));
const documentShape = validator('vacations-v1.schema.json');
const manifestShape = validator('vacations-manifest-v1.schema.json');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const check = (condition, message) => { if (!condition) throw new Error(message); };

function validatePeriods(document, allowSplit = false) {
  check(documentShape(document), ajv.errorsText(documentShape.errors));
  const releaseYear = Number(document.revision.slice(0, 4));
  const ids = new Set();
  for (const period of document.periods) {
    const prefix = period.id.slice(0, 4);
    check(period.id === prefix + '-' + period.type && !ids.has(period.id), '休業IDが重複または不正です');
    ids.add(period.id);
    const year = Number(prefix);
    check(year === releaseYear || (year === releaseYear - 1 && period.type === 'year_end'), '休業IDと配信年度が一致しません');
    check(period.name === vacationNames[period.type], '休業名を春休み・夏休み・冬休みに統一してください');
    check(normalizeVacation(period) === period, '3月31日まで確認済みの休業は終了月の目安を4月にしてください');
    if (!allowSplit && period.type === 'year_end' && period.confirmedThrough >= (year + 1) + '-04-01') {
      check(period.sources.length >= 2, '年度をまたぐ春休みには両年度の出典が必要です');
    }
    check(year >= 1900 && year <= 9998 && period.start >= prefix + '-04-01' &&
      period.start <= (year + 1) + '-03-31', '休業の開始日と年度が一致しません');
    check(period.start <= period.confirmedThrough &&
      period.confirmedThrough <= (year + 1) + '-12-31' &&
      (period.end === null || period.end === period.confirmedThrough), '休業期間が正しくありません');
    check(period.end === null || period.estimatedEndMonth === null, '確定済みの休業に終了月の目安は指定できません');
  }
  const sorted = [...document.periods].sort((a,b) => a.start.localeCompare(b.start));
  for (const [index, period] of sorted.entries()) {
    for (const next of sorted.slice(index + 1)) {
      if (continuousSpring(period, next)) {
        check(allowSplit, '連続する春休みは前年度の学年末休業にまとめてください');
        continue;
      }
      check(period.confirmedThrough < next.start, '休業の確認済み期間が重複しています');
    }
  }
  return document;
}

// アプリと同じく、年度、正式版、後期、改訂番号の順に優先する。
function isNewerRevision(revision, previous) {
  if (!revisionMatches(previous, previous.slice(0, 4), previous[5])) return false;
  const [year, term, number, beta] = revision.split('.');
  const [oldYear, oldTerm, oldNumber, oldBeta] = previous.split('.');
  if (year !== oldYear) return year > oldYear;
  if (beta !== oldBeta) return !beta;
  if (term !== oldTerm) return term === 'F';
  return BigInt(number) > BigInt(oldNumber);
}

export function validateVacations(document, previous) {
  validatePeriods(document);
  if (previous) check(typeof previous.revision === 'string' && isNewerRevision(document.revision, previous.revision),
    '前回より新しい改訂番号を指定してください');
  const year = Number(document.revision.slice(0, 4));
  for (const prior of carriedPeriods(previous, year)) {
    const current = document.periods.find(p => p.id === prior.id);
    const merged = document.periods.find(p => p.id === (year - 1) + '-year_end');
    const successor = current ?? (merged && continuousSpring(merged, prior) ? merged : null);
    check(successor, '前回配信の休業が不足しています: ' + prior.id);
    if (successor === merged) {
      check(prior.type !== 'year_end' || prior.start === successor.start, '前年度の春休みの開始日を維持してください');
      check(prior.sources.every(s => successor.sources.some(item => sourceKey(item) === sourceKey(s))),
        '春休みの出典が不足しています');
    }
  }
  return document;
}

function vacationDocument(draft, revision, previous) {
  // 旧監修ファイルも読み取る。統合で元の不正な日付やIDが隠れないよう先に検証する。
  const periods = includePrevious(draft, previous, Number(revision.slice(0, 4))).map(p => {
    const {reviewed, raw, ...period} = normalizeVacation(p);
    return period;
  });
  const document = validatePeriods({format:'SKTJF-VACATIONS', schemaVersion:1, schoolId:'nittc', revision, periods}, true);
  const combined = mergeSpring(document);
  document.periods = combined.periods.map(({reviewed, ...period}) => period);
  return validateVacations(document, previous);
}

export function reviewVacation(draft, id) {
  check(Array.isArray(draft?.periods) && draft.periods.length <= 128, '休業候補を読み込んでください');
  check(typeof id === 'string' && draft.periods.filter(period => period.id === id).length === 1, '休業を選んでください');
  const periods = draft.periods.filter(period => period.id === id || period.reviewed === true);
  const result = vacationDocument({periods}, vacationYear(draft) + '.S.0');
  check(result.periods.length === periods.length, '連続する春休みをまとめてから承認してください');
}

export function standaloneVacationBase(repository, revision) {
  check(typeof repository === 'string' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.exec(repository)?.[0] === repository &&
    !repository.split('/').some(part => part === '.' || part === '..'), '配信リポジトリを確認してください');
  check(typeof revision === 'string' && revisionMatches(revision, revision.slice(0, 4), revision[5]), '改訂番号を確認してください');
  return `https://github.com/${repository}/releases/download/${vacationTagPrefix}${revision}/`;
}

export function buildVacationAssets(draft, revision, base, previous = draft.previous) {
  check(Array.isArray(draft.periods) && draft.periods.every(period => period.reviewed === true), '長期休業に未確認の項目があります');
  const document = vacationDocument(draft, revision, previous);
  const bytes = Buffer.from(JSON.stringify(document, null, 2) + '\n');
  const manifest = {format:'SKTJF-VACATIONS-MANIFEST', manifestVersion:1, schoolId:'nittc', revision,
    asset:{name:vacationAssetName, url:new URL(vacationAssetName,base).href, sha256:sha256(bytes), dataFormatVersion:1}};
  return new Map([[vacationAssetName,bytes],[vacationManifestName,Buffer.from(JSON.stringify(manifest,null,2)+'\n')]]);
}

export function verifyVacationAssets(files, revision, base, previous) {
  const manifest = parseStrictJson(files.get(vacationManifestName), 16 * 1024);
  check(manifestShape(manifest), ajv.errorsText(manifestShape.errors));
  check(manifest.revision === revision && manifest.asset.url === new URL(vacationAssetName,base).href,
    '長期休業manifestの配信元が一致しません');
  const bytes = files.get(vacationAssetName);
  check(Buffer.isBuffer(bytes) && sha256(bytes) === manifest.asset.sha256, '長期休業のSHA-256が一致しません');
  const document = validateVacations(parseStrictJson(bytes, 512 * 1024), previous);
  check(document.revision === revision, '長期休業の配信改訂番号が一致しません');
  return document;
}
