// Reading and creating office documents. Small models can't parse .docx/.xlsx/.pdf through the
// shell reliably, so these tools hand them plain text in and take simple structures out.
import { decodeText, readTextFile } from './savefile.js';
import { parseCsv } from './transactions.js';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {createHash} from 'node:crypto';
import ExcelJS from 'exceljs';
import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';
import { AlignmentType, Document, ExternalHyperlink, HeadingLevel, LevelFormat, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from 'docx';

const run = promisify(execFile);
// 2026-11-10: Windows already has the OCR/rendering APIs. Use the 5.1 projection host (not pwsh),
// fixed code plus an encoded JSON input; no interpolated user code, policy change, install or network.
const WINDOWS_OCR = String.raw`
$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
try {
 Add-Type -AssemblyName System.Runtime.WindowsRuntime
 $null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
 $null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Foundation,ContentType=WindowsRuntime]
 $null=[Windows.Graphics.Imaging.BitmapTransform,Windows.Foundation,ContentType=WindowsRuntime]
 $null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
 $null=[Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
 $null=[Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]
 $null=[Windows.Data.Pdf.PdfPageRenderOptions,Windows.Data.Pdf,ContentType=WindowsRuntime]
 $null=[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Foundation,ContentType=WindowsRuntime]
 $null=[Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime]
 $null=[Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
 $null=[Windows.Storage.Streams.DataWriter,Windows.Storage.Streams,ContentType=WindowsRuntime]
 $inputData=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($env:AGENT_STUDIO_OCR_INPUT))|ConvertFrom-Json
 $ocr=[Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
 if($null -eq $ocr){throw 'No installed Windows OCR recognition language.'}
 $asTask=[System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object {$_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name.StartsWith('IAsyncOperation')}|Select-Object -First 1
 function Await($operation,[Type]$resultType) {
  $task=$asTask.MakeGenericMethod($resultType).Invoke($null,@($operation))
  if(-not $task.Wait(30000)){throw 'Windows OCR operation timed out.'}
  $task.Result
 }
 function AwaitAction($operation) {
  $method=[System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object {$_.Name -eq 'AsTask' -and -not $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'}|Select-Object -First 1
  $task=$method.Invoke($null,@($operation))
  if(-not $task.Wait(30000)){throw 'PDF rendering timed out.'}
 }
 # Feed the already-authorized file bytes to WinRT; StorageFile's app broker may reject desktop paths.
 $source=New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
 $writer=New-Object Windows.Storage.Streams.DataWriter($source.GetOutputStreamAt(0))
 $writer.WriteBytes([IO.File]::ReadAllBytes($inputData.path))
 $null=Await ($writer.StoreAsync()) ([uint32]);$writer.DetachStream()|Out-Null;$writer.Dispose();$source.Seek(0)
 $isPdf=[IO.Path]::GetExtension($inputData.path) -ieq '.pdf'
 $pdf=$null; $count=1
 if($isPdf){$pdf=Await ([Windows.Data.Pdf.PdfDocument]::LoadFromStreamAsync($source)) ([Windows.Data.Pdf.PdfDocument]);$count=[int]$pdf.PageCount}
 $results=@()
 foreach($number in $inputData.pages) {
  if($number -lt 1 -or $number -gt $count){continue}
  $stream=$null;$pdfPage=$null;$bitmap=$null
  try {
   if($isPdf) {
    $pdfPage=$pdf.GetPage([uint32]($number-1));$stream=New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
    $options=New-Object Windows.Data.Pdf.PdfPageRenderOptions;$options.DestinationWidth=1600
    AwaitAction ($pdfPage.RenderToStreamAsync($stream,$options));$stream.Seek(0)
   } else {$stream=$source.CloneStream();$stream.Seek(0)}
   $decoder=Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
   if(-not $isPdf){$count=[int]$decoder.FrameCount}
   $scale=[Math]::Min(1,([Windows.Media.Ocr.OcrEngine]::MaxImageDimension-1)/[double][Math]::Max($decoder.PixelWidth,$decoder.PixelHeight))
   $transform=New-Object Windows.Graphics.Imaging.BitmapTransform
   $transform.ScaledWidth=[uint32][Math]::Max(1,[Math]::Floor($decoder.PixelWidth*$scale));$transform.ScaledHeight=[uint32][Math]::Max(1,[Math]::Floor($decoder.PixelHeight*$scale))
   $bitmap=Await ($decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,[Windows.Graphics.Imaging.BitmapAlphaMode]::Ignore,$transform,[Windows.Graphics.Imaging.ExifOrientationMode]::RespectExifOrientation,[Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)) ([Windows.Graphics.Imaging.SoftwareBitmap])
   $recognized=Await ($ocr.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
   $lines=@();$lineNumber=0
   foreach($line in $recognized.Lines) {
    $lineNumber++;$rects=@($line.Words|ForEach-Object {$_.BoundingRect})
    $x=($rects|Measure-Object X -Minimum).Minimum;$y=($rects|Measure-Object Y -Minimum).Minimum
    $right=($rects|ForEach-Object {$_.X+$_.Width}|Measure-Object -Maximum).Maximum
    $bottom=($rects|ForEach-Object {$_.Y+$_.Height}|Measure-Object -Maximum).Maximum
    $lines+=@{line=$lineNumber;text=$line.Text;x=$x;y=$y;width=$right-$x;height=$bottom-$y}
   }
   $results+=@{page=[int]$number;status=$(if($lines.Count){'ok'}else{'no_text'});lines=@($lines);scale=$scale}
  }catch{$results+=@{page=[int]$number;status='error';error=$_.Exception.GetBaseException().Message;lines=@()}}
  finally{if($null -ne $bitmap){$bitmap.Dispose()};if($null -ne $pdfPage){$pdfPage.Dispose()};if($null -ne $stream){$stream.Dispose()}}
 }
 @{available=$true;language=$ocr.RecognizerLanguage.LanguageTag;totalPages=$count;pages=@($results)}|ConvertTo-Json -Depth 8 -Compress
} catch {@{available=$false;error=$_.Exception.GetBaseException().Message;pages=@()}|ConvertTo-Json -Depth 4 -Compress}
`;
const OCR_CACHE=new Map();
export async function windowsOcr(file,{pages=[1],signal,execute=run,platform=process.platform}={}) {
  if(platform!=='win32')return {available:false,error:'Windows OCR is unavailable on this operating system.',pages:[]};
  try {
    if((await fs.stat(file)).size>64*1024**2)return {available:false,error:'File exceeds the 64 MiB OCR input limit.',pages:[]};
    const key=createHash('sha256').update(await fs.readFile(file,{signal})).digest('hex')+'|'+JSON.stringify(pages.slice(0,20));
    const cached=OCR_CACHE.get(key);if(execute===run&&cached&&Date.now()-cached.at<300000)return cached.result;
    const executable=path.join(process.env.WINDIR||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const {stdout}=await execute(executable,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(WINDOWS_OCR,'utf16le').toString('base64')],{windowsHide:true,timeout:120000,maxBuffer:4*1024**2,signal,env:{...process.env,AGENT_STUDIO_OCR_INPUT:Buffer.from(JSON.stringify({path:path.resolve(file),pages:pages.slice(0,20)})).toString('base64')}});
    const result=JSON.parse(stdout.replace(/^\uFEFF/,'' ).trim());
    // Re-reading offsets/find on one file must not repeat rendering/OCR; changed bytes never reuse it.
    if(execute===run&&result.available&&result.pages?.every(p=>['ok','no_text'].includes(p.status))){OCR_CACHE.delete(key);OCR_CACHE.set(key,{at:Date.now(),result});while(OCR_CACHE.size>4)OCR_CACHE.delete(OCR_CACHE.keys().next().value);}
    return result;
  }catch(e){return {available:false,error:String(e.message).split('\n')[0].slice(0,180),pages:[]};}
}

function ocrPageText(p,n,error='no result') {
  return [`--- Page ${n} ---`,...(p?.status==='ok'?p.lines.map(l=>`[Page ${n}, line ${l.line}; pixels ${[l.x,l.y,l.width,l.height].map(v=>Math.round(v||0)).join(',')}] ${l.text}`):[p?.status==='no_text'?'[No text recognized; this is not proof that the page is blank.]':`[OCR not read: ${p?.error||error}]`])].join('\n');
}
export function formatOcr(result,{requested=[1],totalPages=1}={}) {
  const map=new Map((result.pages||[]).map(p=>[p.page,p]));
  const read=requested.filter(n=>map.get(n)?.status==='ok'),none=requested.filter(n=>map.get(n)?.status==='no_text');
  const complete=result.available&&read.length===requested.length&&requested.length===totalPages;
  return {complete,text:[`${complete?'COMPLETE':'PARTIAL'} OCR coverage: ${read.length}/${totalPages} page(s) with recognized text; requested ${requested.join(', ')}.`,
    result.available?`Windows OCR language ${result.language}. Pixel locations refer to the rendered/scaled image; recognition may be wrong. Verify important figures.`:`OCR unavailable: ${result.error||'no engine'}. No OCR text was read. Nothing installed.`,
    ...requested.map(n=>ocrPageText(map.get(n),n,result.error)),

    none.length?`No text recognized on page(s): ${none.join(', ')}.`:'',requested.length<totalPages?'Other pages were not OCR-read in this call.':''].filter(Boolean).join('\n')};
}

// 2026-11-10: timed captions are evidence of those intervals, not of an entire video or its description.
export function captionFile(text,{format='vtt'}={}) {
  const parseTime=s=>{const p=s.trim().replace(',','.').split(':');if(p.length<2||p.length>3)return null;const sec=Number(p.at(-1)),min=Number(p.at(-2)),hour=p.length===3?Number(p[0]):0;return /^\d{2}(?:\.\d{3})$/.test(p.at(-1))&&p.slice(0,-1).every(v=>/^\d+$/.test(v))&&sec<60&&min<60&&Number.isSafeInteger(Math.round((hour*3600+min*60+sec)*1000))?hour*3600+min*60+sec:null;};
  const show=s=>{const ms=Math.round(s*1000),h=Math.floor(ms/3600000),m=Math.floor(ms/60000)%60;return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(Math.floor(ms/1000)%60).padStart(2,'0')}.${String(ms%1000).padStart(3,'0')}`;};
  const lines=String(text).replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').split('\n');let invalid=0,overlaps=0,outOfOrder=0,limited=false;const cues=[],gaps=[];
  for(let i=0;i<lines.length;i++) {
    if(/^(?:NOTE(?:\s|$)|STYLE$|REGION$)/.test(lines[i])){while(i+1<lines.length&&lines[i+1].trim())i++;continue;}
    if(!lines[i].includes('-->'))continue;
    const match=lines[i].match(/^\s*(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/);
    const start=match?parseTime(match[1]):null,end=match?parseTime(match[2]):null;
    const sourceLine=i+1,body=[];
    while(i+1<lines.length&&lines[i+1].trim())body.push(lines[++i]);
    if(body.some(line=>/^\s*\d[\d:.,]*\s*-->/.test(line)))invalid++;
    const content=body.join(' ').replace(/<\/?(?:b|i|u|c(?:\.[\w.-]+)?|v(?:\s+[^>]*)?|lang(?:\s+[^>]*)?|ruby|rt)>|<\d{2}:\d{2}(?::\d{2})?\.\d{3}>/gi,'').replace(/&amp;/g,'&').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&nbsp;/g,' ');
    if(start===null||end===null||end<start||!content.trim()){invalid++;continue;}
    if(cues.length>=5000){limited=true;break;}
    const previous=cues.at(-1);if(previous&&start<previous.start)outOfOrder++;
    // Overlaps are counted against the interval union below, including nested cues.
    cues.push({start,end,text:content,sourceLine});
  }
  // Union intervals for gaps: overlapping caption tracks do not manufacture missing intervals.
  let until=null;
  for(const cue of [...cues].sort((a,b)=>a.start-b.start)){if(until!==null&&cue.start<until)overlaps++;if(until!==null&&cue.start-until>2)gaps.push({from:until,to:cue.start});until=Math.max(until??0,cue.end);}
  const first=cues.length?Math.min(...cues.map(c=>c.start)):null,last=cues.length?Math.max(...cues.map(c=>c.end)):null;
  const complete=cues.length>0&&!invalid&&!outOfOrder&&!limited;
  const coverage=`${complete?'COMPLETE':'PARTIAL'} ${format.toUpperCase()} caption-file parse: ${cues.length} cues; first ${first===null?'not listed':show(first)}, last ${last===null?'not listed':show(last)}; ${gaps.length} untimed gap(s) over 2s; ${invalid} invalid cue blocks;${limited?' 5000-cue limit reached; later cues were not parsed;':''} ${overlaps} overlaps; ${outOfOrder} out-of-order cues. Video duration/full speech coverage is unknown; gaps may be silence. A description is not a transcript.`;
  return {complete,cues,gaps,coverage,text:[coverage,...gaps.slice(0,20).map(g=>`Untimed gap: ${show(g.from)}–${show(g.to)}.`),...cues.map((c,i)=>`[cue ${i+1}; file line ${c.sourceLine}; ${show(c.start)} --> ${show(c.end)}] ${c.text}`),!cues.length?'No valid timestamped cues. No transcript text was read.':''].filter(Boolean).join('\n')};
}
const SOFFICE = [
  'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
  'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
].find((p) => fsSync.existsSync(p));

function page(text, offset = 0, max = 6000) {
  const start = Math.max(0, Number(offset) || 0);
  const end = start + max;
  const more = text.length > end ? `\n\n[${text.length - end} more characters. Call again with offset=${end} to continue.]` : '';
  return `Characters ${start}-${Math.min(end, text.length)} of ${text.length}\n\n${text.slice(start, end)}${more}`;
}

// Older or less common formats are converted with LibreOffice when it's installed.
async function convertWithLibreOffice(file, target) {
  if (!SOFFICE) throw new Error(`Can't read ${path.extname(file)} files without LibreOffice.`);
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-studio-convert-'));
  await run(SOFFICE, ['--headless', '--convert-to', target, '--outdir', outDir, file], { windowsHide: true, timeout: 120000 });
  const produced = (await fs.readdir(outDir)).find((f) => f.toLowerCase().endsWith(`.${target}`));
  if (!produced) throw new Error(`LibreOffice could not convert ${path.basename(file)}.`);
  return path.join(outDir, produced);
}

// Best-effort PyMuPDF / pdfplumber fallback for multi-column/table-heavy PDFs when unpdf extracts sparse text.
async function pdfTextPython(buffer) {
  const py = process.platform === 'win32' ? 'python' : 'python3';
  const tmpFile = path.join(os.tmpdir(), `agent-studio-pdf-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  const script = `import sys, json
p = sys.argv[1]
try:
  import fitz
  doc = fitz.open(p)
  pages = [page.get_text("text", sort=True) for page in doc]
  print(json.dumps({"pages": len(pages), "pageTexts": pages}))
except Exception:
  import pdfplumber
  with pdfplumber.open(p) as pdf:
    pages = [(pg.extract_text(layout=True) or "") for pg in pdf.pages]
    print(json.dumps({"pages": len(pages), "pageTexts": pages}))
`;
  try {
    await fs.writeFile(tmpFile, buffer);
    const { stdout } = await run(py, ['-c', script, tmpFile], { windowsHide: true, timeout: 30000, maxBuffer: 20 * 1024 * 1024 });
    const parsed = JSON.parse(stdout.trim());
    if (Array.isArray(parsed?.pageTexts) && parsed.pageTexts.length) {
      return {
        pages: parsed.pages || parsed.pageTexts.length,
        pageTexts: parsed.pageTexts,
        text: parsed.pageTexts.map((t, i) => `--- Page ${i + 1} ---\n${String(t || '').trim()}`).join('\n\n'),
      };
    }
  } catch { /* python pdf fallback optional */ } finally {
    await fs.unlink(tmpFile).catch(() => { /* temp cleanup best-effort */ });
  }
  return null;
}

// Scanned PDF OCR fallback: uses built-in Windows OCR first, then pdftoppm+tesseract if installed.
export async function pdfTextOcr(buffer, totalPages = 5) {
  const pages = Array.from({ length: Math.min(5, Math.max(1, Number(totalPages) || 5)) }, (_, i) => i + 1);
  const tmpFile = path.join(os.tmpdir(), `agent-studio-ocr-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  try {
    await fs.writeFile(tmpFile, buffer);
    if (process.platform === 'win32') {
      const res = await windowsOcr(tmpFile, { pages }).catch(() => { /* windowsOcr optional */ return null; });
      if (res?.available && res.pages?.some((p) => p.status === 'ok' && p.lines?.length)) {
        const pageTexts = res.pages.map((p) => (p.lines || []).map((l) => l.text).join('\n'));
        return {
          pages: res.totalPages || pageTexts.length,
          pageTexts,
          text: pageTexts.map((t, i) => `--- Page ${i + 1} (OCR) ---\n${t.trim()}`).join('\n\n'),
        };
      }
    }
  } catch { /* pdf OCR fallback best-effort */ } finally {
    await fs.unlink(tmpFile).catch(() => { /* temp cleanup best-effort */ });
  }
  return null;
}

export async function pdfText(buffer, { ocr = false } = {}) {
  let out = null;
  try {
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const { totalPages, text } = await extractText(pdf, { mergePages: false });
    out = { pages: totalPages, pageTexts: text, text: text.map((t, i) => `--- Page ${i + 1} ---\n${t.trim()}`).join('\n\n') };
  } catch { /* try python fallback below */ }
  const denseEnough = out && (out.text.replace(/\s+/g, ' ').trim().length / Math.max(1, out.pages)) >= 120;
  if (!denseEnough) {
    const pyOut = await pdfTextPython(buffer);
    if (pyOut && pyOut.text.trim().length > (out?.text?.trim().length || 0)) out = pyOut;
  }
  const stillSparse = !out || (out.text.replace(/\s+/g, ' ').trim().length / Math.max(1, out.pages)) < 40;
  if (ocr && stillSparse) {
    const ocrOut = await pdfTextOcr(buffer, out?.pages || 5);
    if (ocrOut && ocrOut.text.trim().length > (out?.text?.trim().length || 0)) return ocrOut;
  }
  if (!out) throw new Error('Could not parse PDF with unpdf, Python PDF fallback, or OCR.');
  return out;
}

export async function readXlsxBuffer(buffer, { maxRows = 120 } = {}) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  if (!wb.worksheets.length) return 'Empty Excel workbook.';
  const parts = [`Workbook sheets: ${wb.worksheets.map((s) => `${s.name} (${s.actualRowCount} rows)`).join(', ')}`];
  for (const ws of wb.worksheets.slice(0, 6)) {
    const rows = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      if (rows.length < maxRows) {
        const vals = row.values.slice(1).map((_, i) => cellText(row.getCell(i + 1)).replace(/\|/g, '/').replace(/\s+/g, ' ').trim());
        rows.push(`| ${vals.join(' | ')} |`);
        if (rows.length === 1) rows.push(`| ${vals.map(() => '---').join(' | ')} |`);
      }
    });
    const more = ws.actualRowCount > maxRows ? `\n[${ws.actualRowCount - maxRows} more rows not shown]` : '';
    parts.push(`\n## Sheet "${ws.name}"\n${rows.join('\n')}${more}`);
  }
  return parts.join('\n');
}

// A cell as a person sees it. Read raw, 12.5% was "0.125", 0.1 + 0.2 "0.30000000000000004", #DIV/0! its own formula and a title over
// three columns stood there three times (found 2026-12-24).
function cellText(cell) {
  if (cell.isMerged && cell.master && cell.master !== cell && cell.master.row === cell.row) return '';
  const v = cell.value;
  if (v == null) return '';
  const shown = (x) => {
    if (x instanceof Date) { const t = x.toISOString(); return t.slice(11, 16) === '00:00' ? t.slice(0, 10) : t.startsWith('1899-12-3') ? t.slice(11, 16) : `${t.slice(0, 10)} ${t.slice(11, 16)}`; }
    if (typeof x === 'number') {
      const f = String(cell.numFmt || '').replace(/\[[^\]$]*\]/g, ''), exact = (n) => String(Number(n.toPrecision(15)));
      if (/%/.test(f)) return `${exact(x * 100)}%`;
      const sign = f.match(/[$€£]/)?.[0];
      return sign ? `${x < 0 ? '-' : ''}${sign}${Math.abs(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : exact(x);
    }
    if (x && typeof x === 'object' && x.error) return String(x.error);
    return String(x);
  };
  if (v instanceof Date || typeof v === 'number') return shown(v);
  if (typeof v === 'object' && v.error) return String(v.error);
  // Files written by code have no cached result until Excel recalculates; show the formula.
  if (typeof v === 'object' && ('formula' in v || 'sharedFormula' in v)) return v.result != null && v.result !== '' ? shown(v.result) : `=${v.formula || v.sharedFormula}`;
  if (typeof v === 'object' && 'result' in v) return v.result == null ? '' : shown(v.result);
  return cell.text ?? String(v);
}

async function readXlsx(file, sheetName, maxRows = 200, status = {}) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const sheets = sheetName ? [wb.getWorksheet(sheetName)].filter(Boolean) : wb.worksheets;
  if (!sheets.length) throw new Error(`No sheet named "${sheetName}". Sheets: ${wb.worksheets.map((s) => s.name).join(', ')}`);
  status['SHEETS NOT SELECTED']=wb.worksheets.length-sheets.length;status['ROWS NOT EXTRACTED']=0;
  const parts = [`Workbook sheets: ${wb.worksheets.map((s) => `${s.name} (${s.actualRowCount} rows)`).join(', ')}`];
  for (const ws of sheets) {
    const rows = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      if (rows.length < maxRows) rows.push(row.values.slice(1).map((_, i) => cellText(row.getCell(i + 1)).replace(/\|/g, '/')).join(' | '));
    });
    const more = ws.actualRowCount > maxRows ? `\n[${ws.actualRowCount - maxRows} more rows not shown; use run_python with pandas to analyze the full sheet]` : '';
    status['ROWS NOT EXTRACTED']+=Math.max(0,ws.actualRowCount-maxRows);
    parts.push(`\n## Sheet "${ws.name}"\n${rows.join('\n')}${more}`);
  }
  return parts.join('\n');
}

const decode = (s) => s.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim();

// Word → readable text that keeps headings, lists and table rows.
function docxHtmlToText(html) {
  return html
    .replace(/<table[\s\S]*?<\/table>/g, (table) => `\n${[...table.matchAll(/<tr[\s\S]*?<\/tr>/g)]
      .map((tr) => `| ${[...tr[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => decode(c[1]).replace(/\|/g, '/')).join(' | ')} |`)
      .join('\n')}\n`)
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/g, (_, n, t) => `\n${'#'.repeat(Number(n))} ${decode(t)}\n`)
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/g, (_, t) => `- ${decode(t)}\n`)
    .replace(/<p[^>]*>([\s\S]*?)<\/p>/g, (_, t) => `${decode(t)}\n`)
    .replace(/<\/?(ul|ol)[^>]*>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n');
}

// Word tables as rows of cell text.
function docxTables(html) {
  return [...html.matchAll(/<table[\s\S]*?<\/table>/g)].map((t) => [...t[0].matchAll(/<tr[\s\S]*?<\/tr>/g)]
    .map((tr) => [...tr[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => decode(c[1]))));
}

const csvCell = (v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

// Saves each Word table as <name>-table<N>.csv next to the document so run_python can count and
// aggregate exactly. (Counting rows by reading text is where small models make mistakes.)
export async function exportDocxTables(file) {
  const tables = docxTables((await mammoth.convertToHtml({ path: file })).value);
  const base = file.replace(/\.docx$/i, '');
  const out = [];
  for (const [i, rows] of tables.entries()) {
    const csv = `${base}-table${i + 1}.csv`;
    await fs.writeFile(csv, rows.map((r) => r.map(csvCell).join(',')).join('\n'), 'utf8');
    out.push(`${csv}: ${rows.length - 1} data rows; columns: ${(rows[0] || []).join(', ')}`);
  }
  return out;
}

// 2026-11-09: retrieve late clauses without making a small model re-read every preceding page.
// Excerpts are navigation, not a claim that the entire document has been reviewed.
export function documentMatches(text,find,{offset=0,maxMatches=12}={}) {
  const terms=String(find||'').split('|').map(s=>s.trim().toLowerCase()).filter(Boolean);
  if(!terms.length)throw new Error('Give find: words or phrases, separated by | for alternatives.');
  if(terms.length>20||terms.some(s=>s.length>200))throw new Error('Use at most 20 search phrases, each under 200 characters.');
  const start=Math.max(0,Math.floor(Number(offset)||0)),limit=Math.min(20,Math.max(1,Math.floor(Number(maxMatches)||12)));
  const low=text.toLowerCase(),hits=[];let cursor=start;
  while(cursor<text.length&&hits.length<=limit) {
    const at=terms.map(t=>low.indexOf(t,cursor)).filter(n=>n>=0).sort((a,b)=>a-b)[0];if(at===undefined)break;
    hits.push(at);cursor=at+1;
  }
  const shown=hits.slice(0,limit),blocks=[];let end=-1;
  for(const at of shown) {
    const a=Math.max(0,at-180),b=Math.min(text.length,at+300);
    const page=[...text.slice(0,at).matchAll(/^--- Page (\d+) ---/gm)].at(-1)?.[1];
    const cue=[...text.slice(0,at).matchAll(/^\[cue[^\n]+?\]/gm)].at(-1)?.[0]||'';
    // Keep each match's location even when two nearby excerpts overlap.
    blocks.push(`[${page?'Page '+page+'; ':''}${cue?cue+'; ':''}match at character ${at}; excerpt ${a}-${b}]\n${text.slice(a,b)}`);end=at;
  }
  return `Document search: ${shown.length} match(es) shown from character ${start} of ${text.length}.\nThese are excerpts, not a complete document summary. Read surrounding text for exceptions and definitions.\n\n${blocks.join('\n\n')||'No matching text. This does not establish that the document has no such obligation, especially for a scan.'}${hits.length>limit?`\n\n[More matches. Continue the same find with offset=${end+1}.]`:'\n\n[End of matches for these phrases; unrelated clauses were not searched.]'}`;
}

export async function readDocument(file, { sheet, offset, exportTables, find, maxMatches, ocr=false, startPage=1, maxPages=5, signal } = {}) {
  offset=Number.isFinite(Number(offset))?Math.max(0,Math.floor(Number(offset))):0;
  const ext = path.extname(file).toLowerCase();
  let text,coverage='',pageCount=0;const status={};
  if (['.png','.jpg','.jpeg','.bmp','.tif','.tiff','.gif','.webp','.heic','.heif','.avif'].includes(ext)) {
    const result=await windowsOcr(file,{signal}),formatted=formatOcr(result,{totalPages:result.totalPages||1});
    pageCount=result.totalPages||1;status['PAGES WITHOUT TEXT']=pageCount-(result.pages||[]).filter(p=>p.status==='ok').length;
    text=formatted.text;coverage=formatted.text.split('\n').slice(0,2).join('\n');
  } else if (ext === '.vtt'||ext === '.srt') {
    const stat=await fs.stat(file);if(stat.size>10*1024**2)throw new Error('Caption file exceeds the 10 MiB read limit.');
    const parsed=captionFile((await readTextFile(file)).text,{format:ext.slice(1)});text=parsed.text;coverage=parsed.coverage;
    status['INVALID CUES']=Number(parsed.coverage.match(/(\d+) invalid cue/)?.[1]||0);status['UNTIMED GAPS']=parsed.gaps.length;status['PARSE LIMITED']=/cue limit reached/.test(parsed.coverage)?1:0;
  } else if (ext === '.docx') {
    const html = (await mammoth.convertToHtml({ path: file })).value;
    text = docxHtmlToText(html);
    // Tables are always saved as CSV (cheap) so analysis loads them with pandas instead of
    // hand-copying text into code, which in testing turned header rows into data.
    if (docxTables(html).length) {
      const saved = await exportDocxTables(file);
      text = `[Tables in this document were saved as CSV files. To count or analyze them, load them in run_python with df = pandas.read_csv(path); pandas uses the header line as column names automatically, so do NOT skip any rows (no df.iloc[1:]), and check that len(df) equals the data-row count below. Do not retype the table.\n${saved.map((s) => `- ${s}`).join('\n')}]\n\n${text}`;
    }
  } else if (ext === '.xlsx' || ext === '.xlsm') {
    text = await readXlsx(file, sheet,200,status);
  } else if (ext === '.pdf') {
    const { pages, text: t, pageTexts } = await pdfText(await fs.readFile(file));
    pageCount=pages;status['PAGES WITHOUT TEXT']=0;
    const needed=pageTexts.flatMap((value,i)=>ocr||!value.trim()?[i+1]:[]);
    if(!needed.length)text=`PDF with ${pages} pages\n\n${t}`;
    else {
      const start=Math.max(1,Math.floor(Number(startPage)||1)),cap=Math.min(20,Math.max(1,Math.floor(Number(maxPages)||5)));
      const requested=needed.filter(n=>n>=start).slice(0,cap),result=requested.length?await windowsOcr(file,{pages:requested,signal}):{available:false,error:'No OCR pages selected in this range.',pages:[]};
      const records=new Map((result.pages||[]).map(p=>[p.page,p]));
      const failed=needed.filter(n=>records.get(n)?.status!=='ok');
      status['PAGES WITHOUT TEXT']=failed.length;
      coverage=`${failed.length?'PARTIAL':'COMPLETE'} PDF text extraction: ${pages-needed.length} native-text pages; ${needed.length-failed.length}/${needed.length} OCR pages recognized. OCR is fallible; verify important figures.`;
      text=coverage+'\n\n'+pageTexts.map((native,i)=>{const p=records.get(i+1);return p?ocrPageText(p,i+1,result.error):`--- Page ${i+1} ---\n${native.trim()||'[No embedded text. OCR not read; use start_page='+(i+1)+'.]'}`;}).join('\n\n');
      if(!result.available){coverage+=' OCR unavailable: '+result.error;text+='\nOCR unavailable: '+result.error;}
      if(failed.length)text+='\nUnrecognized/not OCR-read pages: '+failed.join(', ')+'.';
    }
  } else if (['.xls', '.ods'].includes(ext)) {
    text = await readXlsx(await convertWithLibreOffice(file, 'xlsx'), sheet,200,status);
  } else if (['.doc', '.odt', '.rtf', '.ppt', '.pptx', '.odp'].includes(ext)) {
    const { text: t } = await pdfText(await fs.readFile(await convertWithLibreOffice(file, 'pdf')));
    text = t;
  } else {
    ({ text } = await readTextFile(file));
  }
  const display=coverage?(find?'PARTIAL display: matching excerpts only.':(Math.max(0,Number(offset)||0)+6000<text.trim().length?'PARTIAL display: more extracted text remains; follow offset.':'Displayed the selected text range; extraction coverage above still applies.')):'';
  const full=text.trim(),rendered=find?documentMatches(full,find,{offset,maxMatches}):page(full, offset);
  // 2026-11-09: extraction is not display coverage. An excerpt/6000-character window cannot
  // establish that all pages were reviewed, even when every page extracted successfully.
  const ranges=find?[...rendered.matchAll(/; excerpt (\d+)-(\d+)\]/g)].map(m=>[+m[1],+m[2]]):[[Math.min(full.length,Math.max(0,Number(offset)||0)),Math.min(full.length,Math.max(0,Number(offset)||0)+6000)]];
  const merged=[];for(const [a,b] of ranges.sort((a,b)=>a[0]-b[0])){const last=merged.at(-1);if(last&&a<=last[1])last[1]=Math.max(last[1],b);else merged.push([a,b]);}
  status['CHARACTERS OUTSIDE VIEW']=full.length-merged.reduce((n,[a,b])=>n+b-a,0);
  if(pageCount){const marks=[...full.matchAll(/^--- Page (\d+) ---/gm)];const shown=new Set(marks.filter((m,i)=>merged.some(([a,b])=>a<(marks[i+1]?.index??full.length)&&b>m.index)).map(m=>+m[1]));if(shown.size<pageCount)status['PAGES IN VIEW']=shown.size;status['PAGES OUTSIDE VIEW']=Math.max(0,pageCount-shown.size);}
  return `${file}\nCOUNTS: ${Object.entries(status).map(([k,v])=>k+'='+v).join('; ')}\n${coverage?coverage+'\n'+display+'\n':''}${rendered}`;
}

// ---- whole documents (for_each) ---------------------------------------------------

// Recognized words only: the pixel positions of ocrPageText would count as numbers that stand in the document.
const ocrWords = (p) => (p.lines || []).map((l) => l.text).join('\n');

/** All the text of a file, not one view of it: { text, unread: pages without readable text }. Scanned pages are OCR-read. */
export async function wholeText(file, { signal, maxOcrPages = 60 } = {}) {
  const ext = path.extname(file).toLowerCase();
  if ((await fs.stat(file)).size > 60 * 1024 ** 2) throw new Error('larger than 60 MB');
  if (['.png', '.jpg', '.jpeg', '.bmp', '.tif', '.tiff', '.gif', '.webp', '.heic', '.heif', '.avif'].includes(ext)) {
    const result = await windowsOcr(file, { signal });
    if (!result.available) throw new Error(`its text can't be read here (${result.error || 'no OCR'})`);
    return { text: (result.pages || []).filter((p) => p.status === 'ok').map(ocrWords).join('\n\n'), unread: [] };
  }
  if (ext === '.docx') return { text: docxHtmlToText((await mammoth.convertToHtml({ path: file })).value), unread: [] };
  if (['.xlsx', '.xlsm'].includes(ext)) return { text: await readXlsx(file, undefined, 100000), unread: [] };
  if (['.xls', '.ods'].includes(ext)) return { text: await readXlsx(await convertWithLibreOffice(file, 'xlsx'), undefined, 100000), unread: [] };
  if (ext === '.pdf' || ['.doc', '.odt', '.rtf', '.ppt', '.pptx', '.odp'].includes(ext)) {
    const { pageTexts } = await pdfText(await fs.readFile(ext === '.pdf' ? file : await convertWithLibreOffice(file, 'pdf')));
    const texts = [...pageTexts], scanned = texts.flatMap((t, i) => (t.trim() ? [] : [i + 1]));
    for (let i = 0; ext === '.pdf' && i < Math.min(scanned.length, maxOcrPages); i += 10) {
      const result = await windowsOcr(file, { pages: scanned.slice(i, Math.min(i + 10, maxOcrPages)), signal });
      if (!result.available) break;
      for (const p of result.pages || []) if (p.status === 'ok') texts[p.page - 1] = ocrWords(p);
    }
    return { text: texts.map((t, i) => `--- Page ${i + 1} ---\n${t.trim()}`).join('\n\n'), unread: texts.flatMap((t, i) => (t.trim() ? [] : [i + 1])) };
  }
  if (['.html', '.htm'].includes(ext)) return { text: decode((await readTextFile(file)).text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d)[^>]*>/gi, '\n')), unread: [] };
  const raw = await fs.readFile(file), { text, encoding } = decodeText(raw);
  if (raw.subarray(0, 4000).includes(0) && !encoding.startsWith('utf16')) throw new Error('not a text or document file');
  return { text, unread: [] };
}

/** All rows of an Excel sheet (the first one unless named) as arrays of text. */
/** The names of a workbook's sheets that have something in them. */
export async function sheetNames(file) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  return wb.worksheets.filter((s) => s.actualRowCount).map((s) => s.name);
}
export async function sheetRows(file, sheetName) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(file);
  const ws = sheetName ? wb.getWorksheet(sheetName) : wb.worksheets.find((s) => s.actualRowCount) || wb.worksheets[0];
  if (!ws) throw new Error(sheetName ? `No sheet named "${sheetName}". Sheets: ${wb.worksheets.map((s) => s.name).join(', ')}` : 'Empty Excel workbook.');
  const rows = [];
  ws.eachRow({ includeEmpty: false }, (row) => { rows.push(Array.from({ length: ws.columnCount }, (_, i) => cellText(row.getCell(i + 1)).replace(/\s+/g, ' ').trim())); });
  return rows;
}

// ---- creating documents ----------------------------------------------------------

// **bold**, *italic*, `code` and [links](https://...). A star counts only right beside a word: "5 * 3 * 2" lost both of its stars.
const INLINE = /(\[[^\]\n]+\]\((?:https?:\/\/|mailto:)[^\s)]+\)|\*\*\*(?=\S)[^*\n]+?(?<=\S)\*\*\*|\*\*(?=\S)(?:[^*\n]|\*(?!\*))+?(?<=\S)\*\*|(?<![\w*])\*(?=[^\s*])[^*\n]+?(?<=[^\s*])\*(?![\w*])|`[^`\n]+`)/g;
function inlineRuns(text, style = {}) {
  // split() with one group: every second piece is one that matched.
  return String(text).split(INLINE).map((part, i) => {
    if (!part) return null;
    if (i % 2 === 0) return new TextRun({ ...style, text: part });
    if (part.startsWith('[')) { const [, label, link] = part.match(/^\[([^\]\n]+)\]\(([^\s)]+)\)$/); return new ExternalHyperlink({ link, children: [new TextRun({ ...style, text: plainInline(label), style: 'Hyperlink' })] }); }
    if (part.startsWith('`')) return new TextRun({ ...style, text: part.slice(1, -1), font: 'Consolas' });
    const stars = part.match(/^\*+/)[0].length;
    return new TextRun({ ...style, text: part.slice(stars, -stars), ...(stars > 1 ? { bold: true } : {}), ...(stars !== 2 ? { italics: true } : {}) });
  }).filter(Boolean);
}
const plainInline = (t) => String(t).replace(/\*\*\*?(?=\S)([^*\n]+?)\*\*\*?/g, '$1').replace(/`([^`\n]+)`/g, '$1');
const tableLine = (l) => l.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim());
const isRule = (l) => /^\s*\|[\s:|-]+\|\s*$/.test(l) && l.includes('--'); // "| - | - |" is a row of empty values

function markdownToDocx(markdown) {
  const children = [], lists = [];
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let counted = null; // the numbered list that is open: { reference, next: [number expected at each level] }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*\|/.test(line)) {
      // Markdown table: collect rows, skip the --- separator.
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) {
        if (!isRule(lines[i])) rows.push(tableLine(lines[i]));
        i++;
      }
      i--;
      children.push(new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: rows.map((cells, r) => new TableRow({
          tableHeader: r === 0,
          children: cells.map((c) => new TableCell({ children: [new Paragraph({ children: r === 0 ? inlineRuns(plainInline(c), { bold: true }) : inlineRuns(c) })] })),
        })),
      }));
      children.push(new Paragraph(''));
      continue;
    }
    if (/^\s*```/.test(line)) { // code: as it is, until the closing marks
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) children.push(new Paragraph({ spacing: { after: 0 }, children: [new TextRun({ text: lines[i], font: 'Consolas', size: 20 })] }));
      children.push(new Paragraph(''));
      continue;
    }
    const h = line.match(/^(#{1,6})\s+(.*?)\s*#*$/);
    if (h) {
      const level = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6][h[1].length - 1];
      children.push(new Paragraph({ heading: h[1].length === 1 && i === 0 ? HeadingLevel.TITLE : level, children: inlineRuns(plainInline(h[2])) }));
      counted = null;
      continue;
    }
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) { children.push(new Paragraph({ thematicBreak: true })); counted = null; continue; }
    const bullet = line.match(/^(\s*)[-*+]\s+(.*)/);
    if (bullet) {
      const box = bullet[2].match(/^\[( |x|X)\]\s+(.*)/);
      children.push(new Paragraph({ bullet: { level: Math.min(Math.floor(bullet[1].length / 2), 3) }, children: inlineRuns(box ? `${box[1] === ' ' ? '☐' : '☑'} ${box[2]}` : bullet[2]) }));
      continue;
    }
    const numbered = line.match(/^(\s*)(\d{1,3})[.)]\s+(.*)/);
    if (numbered) {
      // A real Word list. It goes on over bullets and blank lines as long as the numbers do, and a new "1." starts a new one.
      const n = Number(numbered[2]), level = Math.min(Math.floor(numbered[1].length / 2), 3);
      if (!counted || (level === 0 && counted.next[0] !== n)) {
        counted = { reference: `list-${lists.length + 1}`, next: [] };
        lists.push({ reference: counted.reference, levels: [0, 1, 2, 3].map((l) => ({ level: l, format: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN, LevelFormat.DECIMAL][l], text: `%${l + 1}.`, start: l === 0 ? n : 1, alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 720 * (l + 1) - 360, hanging: 360 } } } })) });
      }
      counted.next[level] = n + 1;
      children.push(new Paragraph({ numbering: { reference: counted.reference, level }, children: inlineRuns(numbered[3]) }));
      continue;
    }
    const quote = line.match(/^\s*>\s?(.*)/);
    if (quote) { children.push(new Paragraph({ indent: { left: 480 }, children: inlineRuns(quote[1], { italics: true }) })); continue; }
    if (line.trim()) counted = /^\s{2,}\S/.test(line) ? counted : null; // an indented line belongs to the item above
    children.push(new Paragraph({ children: inlineRuns(line), alignment: AlignmentType.LEFT }));
  }
  return new Document({ ...(lists.length ? { numbering: { config: lists } } : {}), sections: [{ children }] });
}

// Rows from CSV text or a markdown table.
function parseRows(content) {
  const text = content.replace(/\r\n/g, '\n'), lines = text.split('\n').filter((l) => l.trim());
  if (lines.every((l) => /^\s*\|/.test(l))) return lines.filter((l) => !isRule(l)).map(tableLine).map((row) => row.map((c) => plainInline(c)));
  return parseCsv(text).map((row) => row.map((c) => c.trim())); // a line break inside quotes stays in its cell
}

// What a text in a cell is. A ZIP code keeps its zero (02134 became 2134), a number Excel can't hold exactly stays text
// (…789 became …800), and money, thousands and percent are numbers Excel can add up, shown as they were written.
function asValue(v) {
  if (typeof v !== 'string') return { value: v };
  const s = v.trim();
  if (/^=[^=]/.test(s)) return isFormulaText(s) ? { value: { formula: s.slice(1) } } : { value: v };
  if (/^-?0\d/.test(s) && !/^-?0\d*\.\d/.test(s)) return { value: v };
  if (/^-?\d+(\.\d+)?$/.test(s)) return s.replace(/\D/g, '').length > 15 ? { value: v } : { value: Number(s) };
  let m = s.match(/^(-?)\s?([$€£])\s?(-?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?$/) || (/^\(.*\)$/.test(s) && s.slice(1, -1).match(/^()([$€£])()(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?$/));
  if (m) { const n = Number(m[4].replace(/,/g, '') + (m[5] || '')); return { value: m[1] || m[3] || s.startsWith('(') ? -n : n, numFmt: `"${m[2]}"#,##0${m[5] ? '.00' : ''}` }; }
  m = s.match(/^-?\d{1,3}(?:,\d{3})+(\.\d+)?$/);
  if (m) return { value: Number(s.replace(/,/g, '')), numFmt: `#,##0${m[1] ? `.${'0'.repeat(m[1].length - 1)}` : ''}` };
  m = s.match(/^-?\d+(?:\.(\d+))?\s?%$/);
  if (m) return { value: Number((Number(s.replace(/\s?%$/, '')) / 100).toPrecision(12)), numFmt: `0${m[1] ? `.${'0'.repeat(m[1].length)}` : ''}%` };
  m = s.match(/^(\d{4})-(\d\d)-(\d\d)$/);
  if (m) { const d = new Date(`${s}T00:00:00Z`); if (!Number.isNaN(+d) && d.toISOString().startsWith(s)) return { value: d, numFmt: 'yyyy-mm-dd' }; }
  return { value: v };
}
// "=SUM(B2:B4)" is a formula; "=not a formula" would make Excel call the whole file damaged.
function isFormulaText(s) {
  const bare = s.slice(1).replace(/"[^"]*"/g, '1').replace(/'[^']+'!/g, ''), depth = [...bare].reduce((d, c) => (d < 0 ? d : c === '(' ? d + 1 : c === ')' ? d - 1 : d), 0);
  return depth === 0 && bare.trim() !== '' && [...bare.matchAll(/\$?[A-Za-z_][\w.$]*/g)].every((m) => { const next = bare.slice(m.index + m[0].length).trimStart()[0]; return next === '(' || next === '!' || /^\$?[A-Za-z]{1,3}\$?\d{1,7}$/.test(m[0]) || /^(?:TRUE|FALSE)$/i.test(m[0]) || (/^\$?[A-Za-z]{1,3}$/.test(m[0]) && (next === ':' || bare[m.index - 1] === ':')) || /\d(?:e)$/i.test(bare.slice(0, m.index + 1)); });
}

// ---- formula checking --------------------------------------------------------------
// Small models miscount rows when writing formulas (tested: a SUM that includes its own cell, a
// total that skips the row just above it). Checking the written formulas and reporting problems
// lets the agent fix them itself.

const colNum = (letters) => letters.split('').reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const colName = (n) => { let s = ''; for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
const parseRef = (ref) => { const m = ref.match(/^\$?([A-Z]{1,3})\$?(\d+)$/); return m && { c: colNum(m[1]), r: Number(m[2]) }; };

export function checkFormulas(rows) {
  const cell = (c, r) => rows[r - 1]?.[c - 1];
  const isNum = (v) => typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()));
  const isFormula = (v) => typeof v === 'string' && /^=[^=]/.test(v.trim());
  // The first text cell of a row (its label), '' if none.
  const rowLabel = (r) => (rows[r - 1] || []).find((x) => typeof x === 'string' && x.trim() && !isFormula(x)) || '';
  const cache = new Map();
  const value = (c, r, seen) => {
    const v = cell(c, r);
    if (isFormula(v)) return evaluate(v.trim(), c, r, seen);
    return isNum(v) ? Number(v) : 0;
  };
  function evaluate(f, c, r, seen = new Set()) {
    const key = `${c},${r}`;
    if (cache.has(key)) return cache.get(key);
    if (seen.has(key)) return NaN;
    seen = new Set(seen).add(key);
    let expr = f.slice(1).replace(/\$/g, '')
      .replace(/(SUM|AVERAGE|MIN|MAX|COUNT)\(([A-Z]+\d+):([A-Z]+\d+)\)/gi, (_, fn, a, b) => {
        const A = parseRef(a); const B = parseRef(b);
        const vals = [];
        for (let rr = A.r; rr <= B.r; rr++) for (let cc = A.c; cc <= B.c; cc++) vals.push(value(cc, rr, seen));
        const s = vals.reduce((x, y) => x + y, 0);
        return String({ SUM: s, AVERAGE: vals.length ? s / vals.length : 0, MIN: Math.min(...vals), MAX: Math.max(...vals), COUNT: vals.length }[fn.toUpperCase()]);
      })
      .replace(/\b([A-Z]{1,3}\d+)\b/g, (ref) => { const p = parseRef(ref); return `(${value(p.c, p.r, seen)})`; });
    let out;
    try { out = /^[\d+\-*/().\sNaE]+$/.test(expr) ? Function(`return (${expr})`)() : null; } catch { out = null; }
    cache.set(key, out);
    return out;
  }

  const report = [];
  rows.forEach((row, ri) => row.forEach((v, ci) => {
    if (!isFormula(v)) return;
    const r = ri + 1; const c = ci + 1; const at = `${colName(c)}${r}`;
    const f = v.trim();
    const problems = [];
    const ranges = [...f.matchAll(/([A-Z]{1,3}\d+):([A-Z]{1,3}\d+)/g)].map((m) => [parseRef(m[1]), parseRef(m[2])]);
    for (const [A, B] of ranges) {
      if (c >= A.c && c <= B.c && r >= A.r && r <= B.r) problems.push('it includes its own cell (circular reference)');
      if (A.c === B.c) {
        // A number right next to a one-column range is usually a row the range should include.
        for (const rr of [A.r - 1, B.r + 1]) {
          if (rr >= 1 && rr !== r && isNum(cell(A.c, rr)) && !isFormula(cell(A.c, rr))) problems.push(`it leaves out ${colName(A.c)}${rr} (${cell(A.c, rr)}), right next to the range`);
        }
        let blank = 0;
        for (let rr = A.r; rr <= B.r; rr++) if (!isNum(cell(A.c, rr)) && !isFormula(cell(A.c, rr))) blank++;
        if (blank === B.r - A.r + 1) problems.push('every cell in its range is empty or text');
        // A total row inside the range is counted twice (seen: Total 19 typed in row 6, then
        // =SUM(B2:B6) in an unlabeled row 7, giving 38).
        for (let rr = A.r; rr <= B.r; rr++) {
          const lbl = rowLabel(rr);
          if (rr !== r && /^\s*(grand\s+)?(sub)?totals?\b|^\s*sum\b/i.test(lbl) && isNum(cell(A.c, rr))) problems.push(`its range includes ${colName(A.c)}${rr}, the "${lbl.trim()}" row, so that total is counted twice`);
        }
      }
    }
    const ownLabel = rowLabel(r);
    if (/SUM\(/i.test(f) && !ownLabel && /^\s*(grand\s+)?totals?\b/i.test(rowLabel(r - 1))) {
      problems.push(`it is in an unlabeled row just below the "${rowLabel(r - 1).trim()}" row; put the formula in the Total row itself instead of a typed number`);
    }
    const singles = [...f.replace(/[A-Z]{1,3}\d+:[A-Z]{1,3}\d+/g, '').matchAll(/\b([A-Z]{1,3}\d+)\b/g)].map((m) => m[1]);
    if (singles.some((ref) => { const p = parseRef(ref); return p.c === c && p.r === r; })) problems.push('it refers to its own cell (circular reference)');
    const empty = singles.filter((ref) => { const p = parseRef(ref); const x = cell(p.c, p.r); return x == null || x === ''; });
    if (empty.length) problems.push(`it refers to empty cell${empty.length > 1 ? 's' : ''} ${empty.join(', ')}`);
    const result = evaluate(f, c, r);
    if (Number.isNaN(result) && !problems.some((p) => p.includes('circular'))) problems.push('it is part of a circular chain of formulas');
    const label = row.find((x, i) => i < ci && typeof x === 'string' && x.trim() && !isFormula(x)) || '';
    report.push({ at, formula: f, label, result: Number.isFinite(result) ? Math.round(result * 100) / 100 : null, problems });
  }));
  return report;
}

async function writeXlsx(file, sheets) {
  const wb = new ExcelJS.Workbook();
  for (const s of sheets) {
    const ws = wb.addWorksheet(String(s.name || 'Sheet1').slice(0, 31));
    for (const row of s.rows) {
      const typed = row.map(asValue), added = ws.addRow(typed.map((t) => t.value));
      typed.forEach((t, i) => { if (t.numFmt) added.getCell(i + 1).numFmt = t.numFmt; });
    }
    ws.getRow(1).font = { bold: true };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    if (s.rows.length > 1) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: s.rows[0].length } };
    ws.columns.forEach((col, i) => {
      const width = Math.max(...s.rows.map((r) => String(r[i] ?? '').length), 6);
      col.width = Math.min(width + 2, 60);
    });
  }
  await wb.xlsx.writeFile(file);
}

// format follows the file extension: .docx from markdown; .xlsx from `sheets` or CSV/markdown-table text.
export async function createDocument(file, { content, sheets }) {
  const ext = path.extname(file).toLowerCase();
  await fs.mkdir(path.dirname(file), { recursive: true });
  if (ext === '.docx') {
    if (typeof content !== 'string' || !content.trim()) throw new Error('content (markdown text) is required for .docx');
    await fs.writeFile(file, await Packer.toBuffer(markdownToDocx(content)));
    return `Created Word document ${file}`;
  }
  if (ext === '.xlsx') {
    let list = Array.isArray(sheets) && sheets.length ? sheets : null;
    if (!list) {
      if (typeof content !== 'string' || !content.trim()) throw new Error('Provide sheets ([{name, rows}]) or content as CSV / a markdown table for .xlsx');
      list = [{ name: 'Sheet1', rows: parseRows(content) }];
    }
    // Excel sheet names: at most 31 characters, none of []:*?/\, unique ignoring case. Models break
    // these rules (two sheets named "Expenses" failed a benchmark task), so names are fixed up here.
    const used = new Set();
    const sheetName = (raw, i) => {
      const base = String(raw || `Sheet${i + 1}`).replace(/[[\]:*?/\\]/g, '-').replace(/^'+|'+$/g, '').trim().slice(0, 31) || `Sheet${i + 1}`;
      let name = base;
      for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, 26)} (${n})`;
      used.add(name.toLowerCase());
      return name;
    };
    list = list.map((s, i) => ({ name: sheetName(s.name, i), rows: (s.rows || []).map((r) => (Array.isArray(r) ? r : Object.values(r))) }));
    await writeXlsx(file, list);
    const lines = [`Created Excel workbook ${file} (${list.map((s) => `${s.name}: ${s.rows.length} rows`).join(', ')})`];
    let issues = 0;
    for (const s of list) {
      // Money and percent as the numbers they become, so the check adds up what Excel will.
      const checks = checkFormulas(s.rows.map((row) => row.map((v) => { const t = asValue(v); return typeof t.value === 'number' ? t.value : v; })));
      if (!checks.length) continue;
      lines.push(`Formulas on sheet "${s.name}" (cell: formula = value):`);
      for (const k of checks) {
        issues += k.problems.length ? 1 : 0;
        lines.push(`- ${k.at}${k.label ? ` (${k.label})` : ''}: ${k.formula} = ${k.result ?? '?'}${k.problems.length ? `  ⚠ ${k.problems.join('; ')}` : ''}`);
      }
    }
    if (issues) lines.push(`${issues} formula${issues > 1 ? 's look' : ' looks'} wrong. Rows are numbered from 1 (the first row you passed is row 1). Fix them and call create_document again with the same path.`);
    return lines.join('\n');
  }
  throw new Error('create_document supports .docx and .xlsx. Use write_file for .md, .txt or .csv.');
}
