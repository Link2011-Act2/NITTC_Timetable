// PDF抽出、Web・CLI監修、配信生成で共用する。表示名からIDを作り直さない。
export const vacationNames = {spring:'春休み', summer:'夏休み', winter:'冬休み', year_end:'春休み'};

export function vacationMark(text) {
  const mark = text.match(/^(学年末休業|[春夏冬](?:[季期]休業|休み))(?=$|[\s、,(])/);
  if (!mark) return null;
  const type = {春:'spring', 夏:'summer', 冬:'winter', 学:'year_end'}[mark[1][0]];
  return {type, name:vacationNames[type]};
}

export function vacationYear(draft) {
  return Number(draft.academicYear ?? draft.revision?.slice(0, 4) ??
    Math.max(...draft.periods.map(p => Number(p.id.slice(0, 4)))));
}

export function normalizeVacation(period) {
  const name = vacationNames[period.type];
  const march = period.end === null && period.confirmedThrough?.endsWith('-03-31');
  const estimatedEndMonth = march ? 4 : period.estimatedEndMonth;
  if (name === period.name && estimatedEndMonth === period.estimatedEndMonth) return period;
  return {...period, name, estimatedEndMonth, reviewed:false};
}

export function continuousSpring(earlier, later) {
  return earlier.type === 'year_end' && later.type === 'spring' &&
    Number(earlier.id.slice(0, 4)) + 1 === Number(later.id.slice(0, 4)) &&
    !!earlier.confirmedThrough && !!later.start && later.start >= later.id.slice(0, 4) + '-04-01' &&
    Date.parse(later.start) <= Date.parse(earlier.confirmedThrough) + 86400000;
}

export const sourceKey = ({name,url,sha256,page}) => JSON.stringify([name,url,sha256,page]);

// 両方の期間が入力された時点でまとめる。矢印や授業開始日の候補は確定日として使わない。
export function mergeSpring(draft) {
  const year = vacationYear(draft);
  const earlier = draft.periods.find(p => p.id === (year - 1) + '-year_end');
  const later = draft.periods.find(p => p.id === year + '-spring');
  if (!earlier || !later?.confirmedThrough || !continuousSpring(earlier, later)) return draft;
  if (later.confirmedThrough < later.start || (later.end != null && later.end !== later.confirmedThrough))
    throw Error('春休みの終了日を確認してください');
  const sources = [...new Map([...earlier.sources, ...later.sources].map(s => [sourceKey(s), s])).values()];
  const merged = {...earlier, end:later.end, confirmedThrough:later.confirmedThrough,
    estimatedEndMonth:later.estimatedEndMonth, sources, reviewed:false};
  if (earlier.raw || later.raw) merged.raw = [earlier.raw, later.raw].filter(Boolean).join('\n');
  return {...draft, academicYear:year,
    periods:draft.periods.filter(p => p !== later).map(p => p === earlier ? merged : p),
    periodEvidence:draft.periodEvidence?.map(item => item.id === later.id ? {...item, id:earlier.id} : item)};
}

export function carriedPeriods(previous, year) {
  if (!previous) return [];
  if (previous.format !== 'SKTJF-VACATIONS' || previous.schoolId !== 'nittc' || previous.schemaVersion !== 1 ||
      !Array.isArray(previous.periods) || ![year - 1, year].includes(Number(previous.revision?.slice(0, 4))))
    throw Error('前年度または同じ年度の配信ファイルを選んでください');
  return previous.periods.filter(p => p.id.startsWith(year + '-') || p.id === (year - 1) + '-year_end');
}

export function includePrevious(draft, previous, year) {
  const periods = [...draft.periods];
  for (const prior of carriedPeriods(previous, year)) {
    let index = periods.findIndex(p => p.id === prior.id);
    if (index < 0) {
      // 旧版で別IDだった4月分を、新版で確定・訂正した終了日に上書きしない。
      index = draft.periods.findIndex(p => p.id === (year - 1) + '-year_end' &&
        p.confirmedThrough >= year + '-04-01' && continuousSpring(p, prior));
      if (index < 0) {
        periods.push({...prior, reviewed:false});
        continue;
      }
    }
    if (periods[index].id === (year - 1) + '-year_end') {
      const current = periods[index];
      const added = prior.sources.filter(s => !current.sources.some(item => sourceKey(item) === sourceKey(s)));
      if (added.length) periods[index] = {...current, sources:[...added, ...current.sources], reviewed:false};
    }
  }
  if (new Set(periods.map(p => p.id)).size !== periods.length) throw Error('休業IDが重複しています');
  return periods;
}

export function prepareVacationDraft(draft, previous, year = vacationYear(draft)) {
  const periods = includePrevious(draft, previous, year);
  return mergeSpring({...draft, academicYear:year, periods:periods.map(normalizeVacation)});
}
