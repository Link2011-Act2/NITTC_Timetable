import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  buildVacationAssets, standaloneVacationBase, vacationAssetName, vacationManifestName, verifyVacationAssets
} from '../lib/vacations.js';

const args = process.argv.slice(2);
const previousPath = args.at(-2) === '--previous' ? args.splice(-2)[1] : undefined;
const [action, revision, repository, input, output, ...extra] = args;
const names = [vacationAssetName, vacationManifestName];

try {
  if (!revision || !repository || !input || extra.length ||
      !((action === 'build' && output) || (action === 'validate' && !output))) {
    throw Error('Usage: node bin/vacation-release.mjs build REVISION OWNER/REPO REVIEW.json NEW_DIRECTORY [--previous vacations.json]\n' +
      '       node bin/vacation-release.mjs validate REVISION OWNER/REPO DIRECTORY [--previous vacations.json]');
  }
  const base = standaloneVacationBase(repository, revision);
  const previous = previousPath ? JSON.parse(await readFile(previousPath, 'utf8')) : undefined;
  if (action === 'build') {
    const draft = JSON.parse(await readFile(input, 'utf8'));
    const files = buildVacationAssets(draft, revision, base, previous);
    if (!verifyVacationAssets(files, revision, base, previous).periods.length) throw Error('配信する休業がありません');
    await mkdir(output);
    for (const [name, bytes] of files) await writeFile(join(output, name), bytes, {flag: 'wx'});
  } else {
    const entries = await readdir(input, {withFileTypes: true});
    if (entries.length !== names.length || entries.some(entry => !entry.isFile() || !names.includes(entry.name))) {
      throw Error('休業の配信ファイルは2つ必要です');
    }
    const files = new Map(await Promise.all(names.map(async name => [name, await readFile(join(input, name))])));
    if (!verifyVacationAssets(files, revision, base, previous).periods.length) throw Error('配信する休業がありません');
  }
  console.log(`Valid vacation assets for ${revision}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
