import test from 'node:test';
import assert from 'node:assert/strict';
import { buildVacationAssets, reviewVacation, validateVacations, verifyVacationAssets } from '../lib/vacations.js';
import { prepareVacationDraft, vacationMark } from '../web/vacation-policy.js';

const first = {name:'first.pdf', url:null, sha256:'a'.repeat(64), page:1};
const second = {...first, name:'second.pdf', sha256:'b'.repeat(64)};
const old = {type:'year_end', id:'2026-year_end', name:'学年末休業', start:'2027-02-20',
  confirmedThrough:'2027-03-31', end:null, estimatedEndMonth:null, sources:[first]};
const spring = {type:'spring', id:'2027-spring', name:'春期休業', start:'2027-04-01',
  confirmedThrough:'2027-04-05', end:'2027-04-05', estimatedEndMonth:null, sources:[second]};
const previous = {format:'SKTJF-VACATIONS', schemaVersion:1, schoolId:'nittc', revision:'2026.F.0.Beta', periods:[old]};
const combined = {...old, name:'春休み', confirmedThrough:spring.end, end:spring.end, sources:[first, second]};
function build(periods, revision, prior) {
  const base = 'https://github.com/example/SKTJF/releases/download/vacations-' + revision + '/';
  const draft = {periods:periods.map(p => ({...p, reviewed:true}))};
  return verifyVacationAssets(buildVacationAssets(draft, revision, base, prior), revision, base, prior);
}

test('both school spellings map to the same season without renaming the year-end ID', () => {
  for (const [season,type] of [['春','spring'],['夏','summer'],['冬','winter']]) {
    for (const suffix of ['季休業','期休業','休み']) {
      assert.deepEqual(vacationMark(season + suffix + '、行事'), {type,name:season + '休み'});
    }
  }
  assert.deepEqual(vacationMark('学年末休業'), {type:'year_end',name:'春休み'});
  assert.equal(vacationMark('夏季休業明け'), null);
  const corrected = build([old], '2026.F.1.Beta', previous);
  assert.throws(() => build([old], previous.revision, previous), /改訂番号/);
  assert.throws(() => build([old], '2026.S.9.Beta', previous), /改訂番号/);
  assert.deepEqual(corrected.periods, [{...old,name:'春休み',estimatedEndMonth:4}]);
  assert.throws(() => validateVacations(previous), /休業名/);
  assert.throws(() => validateVacations({...previous, periods:[{...old,name:'春休み'}]}), /4月/);
});

test('review carries both sources and arrow evidence, resets approval and is repeatable', () => {
  const draft = prepareVacationDraft({periods:[{...spring,reviewed:true}],
    periodEvidence:[{id:spring.id,arrowEndCandidate:spring.end}]}, previous);
  assert.deepEqual(draft.periods, [{...combined, reviewed:false}]);
  assert.equal(draft.periodEvidence[0].id, old.id);
  assert.deepEqual(prepareVacationDraft(draft, previous), draft);
  reviewVacation(draft, old.id);
  assert.throws(() => buildVacationAssets(draft, '2027.S.0', 'https://example.org/'), /未確認/);
  assert.throws(() => reviewVacation({...draft, periods:[{...combined,sources:[first]}]}, old.id), /両年度/);
});

test('new users receive a single spring in first and subsequent releases', () => {
  const next = build([spring], '2027.S.0', previous);
  assert.deepEqual(next.periods, [combined]);
  const summer = {...spring, id:'2027-summer',type:'summer',name:'夏期休業',
    start:'2027-08-01', end:'2027-09-25', confirmedThrough:'2027-09-25'};
  const later = build([summer], '2027.F.0', next);
  assert.deepEqual(later.periods, [{...summer,name:'夏休み'},combined]);
  assert.throws(() => validateVacations({...later,periods:later.periods.slice(0,1)}, next), /不足/);
  assert.throws(() => validateVacations({...next,periods:[{...combined,sources:[second,{...second,page:2}]}]}, previous), /出典/);
  assert.deepEqual(build([spring], '2027.S.0').periods, [{...spring,name:'春休み'}]);
});

test('merge overlapping or consecutive records only, including reviewed legacy drafts', () => {
  const early = {...old,name:'春休み',estimatedEndMonth:4};
  const late = {...spring,name:'春休み'};
  const split = {...previous,revision:'2027.S.0',periods:[early,late]};
  assert.throws(() => validateVacations(split), /まとめて/);
  assert.deepEqual(build([spring,old], split.revision).periods, [combined]);
  const overlap = {...combined,end:spring.start,confirmedThrough:spring.start};
  assert.deepEqual(build([overlap,spring], split.revision).periods, [combined]);
  const separate = {...late,start:'2027-04-02'};
  assert.deepEqual(build([early,separate], split.revision).periods, [early,separate]);
  assert.throws(() => build([spring,spring], split.revision), /重複/);
  assert.throws(() => build([old], '2028.S.0'), /配信年度/);
  assert.throws(() => build([old,{...spring,start:'2027-03-31'}], split.revision), /開始日/);
});
