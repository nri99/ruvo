// Benchmark tasks taken from the user's own Ruvo sessions (same wording), so changes are
// measured against the work actually done on this PC. Web results change over time, so graders check
// what a good answer must contain (sources, prices, required facts, output files) rather than exact
// values; the office and PC tasks are checked exactly against the files the agent wrote.
// Run: node scripts/eval/run.mjs --set real
import fs from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';

const result = (checks) => ({ pass: checks.every((c) => c[1]), checks: checks.map(([name, ok, info]) => `${ok ? 'ok  ' : 'FAIL'} ${name}${info ? ` (${info})` : ''}`) });
const urls = (s) => [...new Set(String(s).match(/https?:\/\/[^\s)\]>"'`|*]+/g) || [])];
const money = (s) => (String(s).match(/\$\s?\d[\d,]*(\.\d\d)?/g) || []);
const filesIn = (ws) => { try { return fs.readdirSync(ws, { recursive: true }).map(String).filter((f) => !f.startsWith('.agent')); } catch { return []; } };

export const REAL_TASKS = [
  {
    id: 'real-budget',
    role: 'office',
    setup() {},
    task: 'Create budget.xlsx with a monthly household budget: income, 10 typical expense categories with example amounts, and a sheet that totals expenses by category. Then read it back and tell me the monthly total and the largest category, computed with Python.',
    async grade(ws, run) {
      const file = path.join(ws, 'budget.xlsx');
      if (!fs.existsSync(file)) return result([['budget.xlsx exists', false]]);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.readFile(file);
      // Expense rows: numeric amounts on the sheet that isn't the totals sheet, excluding income/total rows.
      const amounts = new Map();
      for (const ws_ of wb.worksheets) {
        if (/income|revenue|earning/i.test(ws_.name) && !/expense|budget|spend/i.test(ws_.name)) continue; // income-only sheets
        ws_.eachRow((row) => {
          const cells = row.values.slice(1);
          const label = cells.find((c) => typeof c === 'string');
          const num = cells.map((c) => (typeof c === 'number' ? c : typeof c?.result === 'number' ? c.result : null)).find((n) => n != null);
          // Negative rows (tax deductions, withholding) belong to the income side, not to expenses.
          if (label && num != null && num > 0 && !/\b(income|salary|bonus|total|net|remaining|balance|savings rate|tax|taxes|deductions?|withholding)\b/i.test(label)) amounts.set(label.trim().toLowerCase(), num);
        });
      }
      const values = [...amounts.values()];
      const total = values.reduce((a, b) => a + b, 0);
      const largest = [...amounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
      const answer = String(run.answer || '');
      const answerNums = (answer.match(/\d[\d,]*(\.\d+)?/g) || []).map((n) => Number(n.replace(/,/g, '')));
      return result([
        ['two or more sheets (budget + totals by category)', wb.worksheets.length >= 2, `${wb.worksheets.length} sheet(s)`],
        ['at least 10 expense categories', amounts.size >= 10, `${amounts.size} found`],
        ['answer states the monthly expense total', answerNums.some((n) => Math.abs(n - total) < 1), `file total ${total.toFixed(2)}`],
        ['answer names the largest category', largest && answer.toLowerCase().includes(largest.split(/\s+/)[0]), `largest: ${largest}`],
      ]);
    },
  },
  {
    id: 'real-pc-health',
    role: 'it',
    setup() {},
    task: 'Run the pc-health-check playbook on this computer and save the report.',
    grade(ws, run) {
      const reports = filesIn(ws).filter((f) => /\.(md|docx|txt|html)$/i.test(f));
      const text = reports.map((f) => { try { return fs.readFileSync(path.join(ws, f), 'utf8'); } catch { return ''; } }).join('\n');
      return result([
        ['a report file was saved', reports.length > 0, reports.join(', ') || 'none'],
        ['report covers disk space', /disk|drive|storage|free space/i.test(text)],
        ['report covers memory and CPU', /memory|ram/i.test(text) && /cpu|processor/i.test(text)],
        ['report covers updates or security', /update|defender|firewall|antivirus|security/i.test(text)],
        ['answer gives the report path', /\.(md|docx|txt|html)/i.test(String(run.answer || ''))],
      ]);
    },
  },
  {
    id: 'real-usaa',
    role: 'general',
    setup() {},
    task: 'now do research into making our ussaa accounts one jointt account',
    grade(ws, run) {
      const a = String(run.answer || '');
      return result([
        ['explains how to add a joint owner or open a joint account', /joint/i.test(a) && /(add|open)/i.test(a)],
        ['covers eligibility / membership', /member|eligib/i.test(a)],
        ['gives a way to do it (online, phone or form)', /(online|app|call|phone|1-?800|form|branch|mobile)/i.test(a)],
        ['cites at least one source link', urls(a).length >= 1, `${urls(a).length} link(s)`],
      ]);
    },
  },
  {
    id: 'real-statefarm',
    role: 'general',
    setup() {},
    task: 'research how to add my wife to my statefarm insurance if she already has statefarm',
    grade(ws, run) {
      const a = String(run.answer || '');
      return result([
        ['mentions contacting the State Farm agent', /agent/i.test(a)],
        ['covers combining policies / household', /(combin|merge|household|add (her|your spouse|your wife)|same policy|multi)/i.test(a)],
        ['mentions discounts or cost impact', /discount|premium|sav|cost/i.test(a)],
        ['cites at least one source link', urls(a).length >= 1, `${urls(a).length} link(s)`],
      ]);
    },
  },
  {
    id: 'real-car-rental',
    role: 'researcher',
    setup() {},
    task: 'find me a car rental deal in abq for my trip. we land at 04:20PM on the 23rd of jan and flight out at 08:40AM on the 26th of jan. i am 23',
    grade(ws, run) {
      const a = String(run.answer || '');
      return result([
        ['at least 3 priced options', money(a).length >= 3, `${money(a).length} prices`],
        ['addresses the under-25 fee', /(young|under[- ]25|underage|age)/i.test(a) && /fee|surcharge/i.test(a)],
        ['links to where to book', urls(a).length >= 1, `${urls(a).length} link(s)`],
        ['uses the right dates (Jan 23-26)', /23/.test(a) && /26/.test(a)],
      ]);
    },
  },
  {
    id: 'real-flight',
    role: 'researcher',
    setup() {},
    task: 'research the best flight deals now. i am flying out on bna to abq january 23 - january 26',
    grade(ws, run) {
      const a = String(run.answer || '');
      return result([
        ['gives fares', money(a).length >= 1, `${money(a).length} prices`],
        ['names airlines', /(delta|american|united|southwest|allegiant|frontier|spirit|alaska)/i.test(a)],
        ['links to a source', urls(a).length >= 1],
      ]);
    },
  },
  {
    id: 'real-ai-rumors',
    role: 'coder',
    setup() {},
    task: 'find the latest AI model rumors on the web',
    grade(ws, run) {
      const a = String(run.answer || '');
      return result([
        ['cites several sources', urls(a).length >= 3, `${urls(a).length} link(s)`],
        ['names specific models or companies', (a.match(/(gpt|claude|gemini|llama|grok|qwen|deepseek|mistral|openai|anthropic|google|meta|xai)/gi) || []).length >= 3],
        ['marks rumors as unconfirmed', /(rumou?r|report|unconfirmed|leak|alleged|speculat)/i.test(a)],
      ]);
    },
  },
  {
    id: 'real-travel-deals',
    role: 'general',
    setup() {},
    task: 'figure out how to find the best travel deals all the time. anytime. they have to be steals',
    grade(ws, run) {
      const a = String(run.answer || '') + filesIn(ws).map((f) => { try { return fs.readFileSync(path.join(ws, f), 'utf8'); } catch { return ''; } }).join('\n');
      const tools = (a.match(/(google flights|going|hopper|skyscanner|kayak|secret flying|airfarewatchdog|the flight deal|scott'?s cheap|momondo|kiwi|hotwire|priceline|travelzoo)/gi) || []).map((s) => s.toLowerCase());
      return result([
        ['recommends at least 4 specific deal tools', new Set(tools).size >= 4, [...new Set(tools)].join(', ')],
        ['explains price alerts or tracking', /alert|track|notif/i.test(a)],
        ['covers mistake fares or flexible dates', /(mistake|error) fare|flexib|explore/i.test(a)],
      ]);
    },
  },
];
