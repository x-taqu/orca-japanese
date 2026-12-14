#!/usr/bin/env node
// 停止した run の「失敗した step」と「その step のエラー1行」を控える。
// 報告 job の Issue 本文に載せるため、ログ全体は持ち出さない。書き写す行は1行に絞り、
// 秘密らしい値（鍵・トークン・URL の資格情報）を伏せてから切り詰める。GitHub のマスクは
// 当てにしない。API が使えないときは何も書かずに終わる（報告そのものは止めない）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 1行の長さの上限。Issue の本文を膨らませず、途中で切ったことが分かるようにする。
export const MAX_LINE = 200;
const FAILED = new Set(['failure', 'timed_out']);

export function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith('--')) continue;
    const name = key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) { args[name] = true; continue; }
    args[name] = next;
    i += 1;
  }
  return args;
}

// Actions のログは各行の先頭に ISO 時刻と空白が付く。比較しやすいよう落とす。
export function stripTimestamp(line) {
  return String(line).replace(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z /, '');
}

// ログの飾り（##[group] など）と env のダンプは「意味のある行」に数えない。
function isNoise(line) {
  const text = line.trim();
  if (!text) return true;
  if (/^##\[(?:group|endgroup|command|debug|section|warning)\]/.test(text)) return true;
  if (/^(?:shell|env|working-directory):/.test(text)) return true;
  // env のダンプは行頭が字下げされている（"  BASE: …"）。"ERROR: …" は残す。
  if (/^\s+[A-Z][A-Z0-9_]{2,}: \S/.test(line)) return true;
  if (/^\(node:\d+\)/.test(text)) return true;
  return false;
}

// 秘密らしい値を伏せる。この step の env にあるのは GITHUB_TOKEN だけなので、
// ほかの鍵は「名前」ではなく「形」で捕まえる。迷う形は伏せる側に倒す。
export function scrubSecrets(line) {
  let text = String(line).replace(/[\u0000-\u001f\u007f]/g, ' ');
  // 実行中の環境にある鍵の値そのもの（名前が分かっている秘密だけ）。
  for (const name of ['DEEPL_AUTH_KEY', 'GEMINI_API_KEY', 'GITHUB_TOKEN', 'GH_TOKEN', 'JA_PACK_PUSH_TOKEN']) {
    const value = process.env[name];
    if (typeof value === 'string' && value.length >= 8) {
      text = text.split(value).join('***');
    }
  }
  text = text
    // ヘッダーの形。値は引用符付きでも丸ごと伏せる（閉じる引用符は残す）。
    .replace(/(DeepL-Auth-Key)\s*[:=]?\s*["']?[^\s"']+(?=["']?(?:\s|$))/gi, '$1 ***')
    .replace(/((?:Proxy-)?Authorization\s*:\s*(?:Basic|Bearer|Digest|Token|Negotiate))\s+\S+/gi, '$1 ***')
    // 鍵の形そのもの（ログに変数名が出てこない場合）。DeepL は UUID 形＋:fx、Gemini は AIza…。
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?::fx)?\b/gi, '***')
    .replace(/\b[0-9a-f]{32}:fx\b/gi, '***')
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '***')
    .replace(/\b(gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})/g, '***')
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, '***')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, 'Bearer ***')
    .replace(/([A-Za-z_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Za-z_]*)\s*[=:]\s*\S+/gi, '$1=***')
    .replace(/:\/\/[^/\s:@]+:[^@\s]+@/g, '://***@')
    .replace(/\s+/g, ' ')
    .trim();
  return text;
}

export function truncateLine(line, limit = MAX_LINE) {
  const text = String(line);
  return text.length <= limit ? text : text.slice(0, Math.max(0, limit - 1)) + '…';
}

// Actions のログは step ごとに `##[group]Run …` で始まる。step の範囲を切り出し、
// 失敗した step の外（continue-on-error や if: always() の後続 step）の行を拾わない。
const STEP_BLOCK = /^##\[group\]Run /;

export function stepBlocks(lines) {
  const blocks = [];
  let current = null;
  for (const line of lines) {
    if (STEP_BLOCK.test(line)) {
      if (current) blocks.push(current);
      current = [line];
    } else if (current) {
      current.push(line);
    }
  }
  if (current) blocks.push(current);
  return blocks;
}

// `##[error]Process completed` の直前の行は、チェック表を出した step では表の最終行
// （"| 7 | 掲載 | OK | ok |"）になる。停止を表す行（結果の列が「停止」）を先に選ぶ。
const STOP_ROW = /^\|\s*(?:-|\d+)\s*\|[^|]*\|\s*停止\s*\|/;

function blockScope(lines, blockIndex) {
  const blocks = stepBlocks(lines);
  if (blocks.length === 0) return lines;
  if (Number.isInteger(blockIndex) && blockIndex >= 0 && blockIndex < blocks.length) {
    return blocks[blockIndex];
  }
  // 位置が分からないときは、最初の「Process completed」を含む step の範囲に限る。
  const block = blocks.find((blockLines) => blockLines.some((line) =>
    /^##\[error\]Process completed with exit code/.test(line.trim())));
  return block ?? lines;
}

// ログから理由の行を選ぶ。優先順は (1) 停止を表すチェック表の行（③④ のような複数も）、
// (2) 意味のある ##[error]、(3) ##[error]Process completed の直前の行、
// (4) 最後に出てくるエラーらしい行。どれも無ければ空の配列。
// blockIndex は失敗した step の位置（jobs API の steps の並びから数えた、実際に動いた
// step の番号）。
// 停止行は、失敗した step の中だけではなく、同じ job のほかの step の出力（前に走った
// 機械チェックの表など）と checks.md からも探す。最終チェックのように表を出さない step が
// 失敗したとき、理由は前の step の表か checks.md にしか無いため。
export function pickErrorLines(logText, { blockIndex = null, limit = 3, checks = '' } = {}) {
  const lines = String(logText ?? '').split(/\r?\n/).map((line) => stripTimestamp(line).trimEnd());
  const scope = blockScope(lines, blockIndex);

  const rows = [];
  const add = (line) => {
    const text = String(line).trim();
    if (text.length === 0 || !STOP_ROW.test(text) || rows.includes(text) || rows.length >= limit) return;
    rows.push(text);
  };
  for (const line of scope) add(line);
  if (rows.length < limit) for (const line of lines) add(line);
  if (rows.length < limit && checks) {
    for (const line of String(checks).split(/\r?\n/)) add(line);
  }
  if (rows.length > 0) return rows.map((row) => truncateLine(scrubSecrets(row)));

  for (let i = scope.length - 1; i >= 0; i -= 1) {
    const match = /^##\[error\](.*)$/.exec(scope[i].trim());
    if (match && !/^Process completed with exit code/.test(match[1].trim())) {
      return [truncateLine(scrubSecrets(match[1]))];
    }
  }
  for (let i = scope.length - 1; i >= 0; i -= 1) {
    if (!/^##\[error\]Process completed with exit code/.test(scope[i].trim())) continue;
    for (let j = i - 1; j >= 0; j -= 1) {
      if (isNoise(scope[j]) || /^Post job cleanup\.$/.test(scope[j].trim())) continue;
      return [truncateLine(scrubSecrets(scope[j]))];
    }
  }
  for (let i = scope.length - 1; i >= 0; i -= 1) {
    if (isNoise(scope[i])) continue;
    if (/(?:^|[\s:])(?:error|failed|failure|Error|Failed|Failure|失敗)/.test(scope[i])) {
      return [truncateLine(scrubSecrets(scope[i]))];
    }
  }
  return [];
}

// 1行だけ使う呼び側（テストや単純な用途）向け。
export function pickErrorLine(logText, options = {}) {
  return pickErrorLines(logText, options)[0] ?? '';
}

// 実行そのものが作られない step（ログに `##[group]Run …` の範囲を持たない）。
const SYNTHETIC_STEP = /^(?:Set up job|Complete job|Pre Run |Post Run )/;

// 失敗した step がログの何番目の範囲かを、実際に動いた step を数えて求める。
const executedStepsBefore = (steps, index) => steps
  .slice(0, index)
  .filter((step) => step.conclusion !== 'skipped' && !SYNTHETIC_STEP.test(step.name ?? ''))
  .length;

// jobs API の応答から、失敗した job と step を取り出す（実行順に最大3件まで）。
export function findFailures(jobs) {
  return (jobs ?? [])
    .filter((job) => FAILED.has(job.conclusion))
    .sort((a, b) => String(a.started_at ?? '').localeCompare(String(b.started_at ?? '')))
    .slice(0, 3)
    .map((job) => {
      const steps = job.steps ?? [];
      const failed = steps
        .map((step, index) => ({ step, index }))
        .filter(({ step }) => FAILED.has(step.conclusion));
      return {
        job: job.name,
        id: job.id,
        steps: failed.map(({ step }) => step.name),
        firstStep: failed[0]?.step.name ?? null,
        // 失敗した step のログ範囲。分からなければ null（呼び側が全体から選ぶ）。
        firstBlockIndex: failed.length > 0 ? executedStepsBefore(steps, failed[0].index) : null,
      };
    });
}

export function buildStopReason({ jobs, log = '', runUrl = null, checks = '' }) {
  const failures = findFailures(jobs);
  if (failures.length === 0) return null;
  const primary = failures[0];
  // 失敗した step の範囲を優先しつつ、停止を表すチェック表の行は同じ job のほかの step や
  // checks.md からも拾う。後続の continue-on-error / if: always() の「エラーの行」は拾わない。
  const lines = log || checks
    ? pickErrorLines(log, { blockIndex: primary.firstBlockIndex, checks })
    : [];
  return {
    runUrl,
    failures: failures.map(({ job, steps }) => ({ job, steps })),
    // line は 1 行だけ使う呼び側のため。lines が実際の理由（最大3行）。
    error: { job: primary.job, step: primary.firstStep, line: lines[0] ?? '', lines },
  };
}

function apiBase() {
  return process.env.GITHUB_API_URL || 'https://api.github.com';
}

async function github(url) {
  const headers = { 'User-Agent': 'orca-japanese-pack-builder', Accept: 'application/vnd.github+json' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = 'Bearer ' + process.env.GITHUB_TOKEN;
  const response = await fetch(apiBase() + url, {
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error('GitHub HTTP ' + response.status + ' for ' + url);
  return response;
}

export async function stopReasonFromRun({ repo, runId, checks = '' }) {
  const jobsResponse = await (await github(`/repos/${repo}/actions/runs/${runId}/jobs?per_page=100`)).json();
  const jobs = jobsResponse.jobs ?? [];
  const failures = findFailures(jobs);
  if (failures.length === 0) return null;
  let runUrl = null;
  try {
    runUrl = (await (await github(`/repos/${repo}/actions/runs/${runId}`)).json()).html_url ?? null;
  } catch {
    // URL は無くても理由は書ける。
  }
  const failedJob = jobs.find((job) => job.id === failures[0].id);
  let log = '';
  if (failedJob) {
    try {
      // ログは 302 で署名付き URL に飛ぶ。fetch の redirect: 'follow' でそのまま取れる
      // （Accept を text/plain にすると 415 になるので、API の既定のままにする）。
      log = await (await github(`/repos/${repo}/actions/jobs/${failedJob.id}/logs`)).text();
    } catch (error) {
      // ログだけ取れないときは、step の名前だけでも Issue に残す。
      console.warn('stop-reason: log unavailable: ' + error.message);
    }
  }
  return buildStopReason({ jobs, log, runUrl, checks });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const repo = args.repo || process.env.GITHUB_REPOSITORY;
    // checks.md は report job が artifact から復元したもの。表がログに出ない step の理由を拾う。
    const checks = args.checks && fs.existsSync(args.checks) ? fs.readFileSync(args.checks, 'utf8') : '';
    let stop = null;
    if (args.run) {
      if (!repo) throw new Error('Specify --repo or set GITHUB_REPOSITORY');
      stop = await stopReasonFromRun({ repo, runId: String(args.run), checks });
    } else if (args.jobs) {
      const jobs = JSON.parse(fs.readFileSync(args.jobs, 'utf8'));
      const log = args.log && fs.existsSync(args.log) ? fs.readFileSync(args.log, 'utf8') : '';
      stop = buildStopReason({
        jobs: Array.isArray(jobs) ? jobs : jobs.jobs ?? [],
        log,
        checks,
        runUrl: args.runUrl ?? null,
      });
    } else {
      throw new Error('Specify --run <id> or --jobs <file>');
    }
    if (!stop) {
      // 前の run の控えが残っていても、通った run の Issue に停止理由を出さない。
      if (args.out) fs.rmSync(args.out, { force: true });
      console.log('stop-reason: no failed step');
    } else {
      if (args.out) {
        fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
        fs.writeFileSync(args.out, JSON.stringify(stop, null, 2) + '\n');
      } else {
        console.log(JSON.stringify(stop, null, 2));
      }
      const lines = Array.isArray(stop.error.lines) ? stop.error.lines : [stop.error.line];
      console.log('stop-reason: ' + stop.error.job + ' / ' + (stop.error.step ?? '?') + ': '
        + (lines.filter(Boolean).join(' / ') || '（ログから理由を取り出せませんでした）'));
    }
  } catch (error) {
    // 理由が取れないことで報告 job を止めない。Issue には従来どおり「ログを確認」と出る。
    console.warn('stop-reason: ' + error.message);
  }
}
