import { readFile, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { exit, stderr, stdin, stdout } from 'node:process';
import { reviewVacation } from '../lib/vacations.js';
import { mergeSpring, normalizeVacation, prepareVacationDraft } from '../web/vacation-policy.js';

const [input, output, flag, previousPath, ...extra] = process.argv.slice(2);

async function review() {
  if (!input || !output || !stdin.isTTY || extra.length || (flag && (flag !== '--previous' || !previousPath))) {
    throw Error('Usage: node bin/review-vacations.mjs DRAFT.json NEW_REVIEW.json [--previous vacations.json]');
  }
  const previous = previousPath ? JSON.parse(await readFile(previousPath, 'utf8')) : undefined;
  let draft = prepareVacationDraft(JSON.parse(await readFile(input, 'utf8')), previous);
  if (!Array.isArray(draft.periods)) throw Error('休業候補が見つかりません');
  const rl = createInterface({input:stdin, output:stdout, terminal:false});
  try {
    for (const period of draft.periods) {
      // 統合時に置き換えた前年度の候補は、両年度の出典と一緒に承認済み。
      if (!draft.periods.includes(period)) continue;
      const {id} = period;
      const through = period.confirmedThrough ? '確認済み ' + period.confirmedThrough : '終了日未確認';
      console.log('\n' + period.name, period.start ?? '開始日未確認', '～', period.end ?? through, period.reviewed ? '（確認済み）' : '');
      for (const source of period.sources) console.log(' ', source.url ?? source.name, 'p.' + source.page);
      const evidence = draft.periodEvidence?.filter(item => item.id === period.id) ?? [];
      for (const arrow of evidence) {
        const kind = arrow.arrowEndCandidate ? '終点候補' : '続きがある期間の最終日候補';
        console.log('  矢印の' + kind, arrow.arrowEndCandidate ?? arrow.arrowThroughCandidate);
      }
      const start = (await rl.question('照合済みの開始日 (YYYY-MM-DD、空欄でスキップ) ')).trim();
      if (!start) continue;
      const end = (await rl.question('確定した終了日 (YYYY-MM-DD、未確定なら空欄) ')).trim() || null;
      const confirmedThrough = end ?? (await rl.question('休業を確認できた最終日 (YYYY-MM-DD) ')).trim();
      const month = end || confirmedThrough.endsWith('-03-31') ? '' : (await rl.question('終了月の目安 (1–12、不明なら空欄) ')).trim();
      const candidate = { ...period, start, end, confirmedThrough, estimatedEndMonth: month ? Number(month) : null };
      try {
        const edited = {...draft, periods:draft.periods.map(p => p === period ? normalizeVacation(candidate) : p)};
        const updated = mergeSpring(edited);
        const target = updated === edited ? id : (draft.academicYear - 1) + '-year_end';
        const item = updated.periods.find(p => p.id === target);
        reviewVacation(updated, target);
        console.log(item.name, item.start, '～', item.end ?? ('未確定・確認済み ' + item.confirmedThrough));
        if (updated !== edited) {
          console.log('前年度の春休みとまとめます');
          for (const source of item.sources) console.log(' ', source.url ?? source.name, 'p.' + source.page);
        }
        const confirmed = (await rl.question('この内容を確認済みにしますか？ [y/N] ')).trim().toLowerCase();
        if (confirmed === 'y') {
          item.reviewed = true;
          draft = updated;
        }
      } catch (error) {
        console.error('保存せず次の候補へ進みます。' + error.message);
      }
    }
    await writeFile(output, JSON.stringify(draft,null,2)+'\n', {flag:'wx'});
  } finally {
    rl.close();
  }
}

try {
  await review();
  stdout.write('確認結果を保存しました。\n', () => exit(0));
} catch (error) {
  stderr.write(error.message + '\n', () => exit(1));
}
