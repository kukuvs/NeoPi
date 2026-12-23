import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const MAX_FILE = 24 * 1024 * 1024
const MAX_TEXT = 100_000
const MAX_PDF_INFLATED = 16 * 1024 * 1024

function safeLocalFile(cwd: string, input: string) {
  if (typeof input !== 'string' || !input || /[\x00-\x1f\x7f:]/.test(input) || path.isAbsolute(input) || /^(?:\\|\/|[A-Za-z]:)/.test(input)) throw new Error('Use one relative file name from the current workspace')
  const root = fs.realpathSync(cwd), candidate = path.resolve(root, input)
  const rel = path.relative(root, candidate)
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error('File must be inside the current workspace')
  const st = fs.lstatSync(candidate)
  if (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 || fs.realpathSync(candidate) !== candidate || st.size > MAX_FILE) throw new Error('File must be a regular, unlinked document under 24 MiB')
  return { file: candidate, bytes: fs.readFileSync(candidate) }
}

function cleanText(s: string) { return s.replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07]*(?:\x07|\x1b\\)?)/g, '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '') }
function decodeXml(s: string) { return cleanText(s.replace(/<w:tab\b[^>]*\/>/g, '\t').replace(/<w:br\b[^>]*\/>/g, '\n').replace(/<\/w:p\s*>/g, '\n').replace(/<[^>]*>/g, '').replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_m, e) => { if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)); return Number.isFinite(n) && n <= 0x10ffff ? String.fromCodePoint(n) : '' } return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as any)[e.toLowerCase()] })) }
function zipEntry(b: Buffer, wanted: string) {
  const min = Math.max(0, b.length - 65557); let eocd = -1
  for (let i = b.length - 22; i >= min; i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  if (eocd < 0 || b.readUInt16LE(eocd + 4) || b.readUInt16LE(eocd + 6) || b.readUInt16LE(eocd + 8) !== b.readUInt16LE(eocd + 10)) throw new Error('Unsupported or invalid DOCX ZIP directory')
  const count = b.readUInt16LE(eocd + 10), start = b.readUInt32LE(eocd + 16); if (count > 2048) throw new Error('DOCX contains too many ZIP entries')
  let p = start
  for (let i = 0; i < count; i++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) throw new Error('Invalid DOCX ZIP entry')
    const method = b.readUInt16LE(p + 10), csize = b.readUInt32LE(p + 20), usize = b.readUInt32LE(p + 24), nl = b.readUInt16LE(p + 28), el = b.readUInt16LE(p + 30), cl = b.readUInt16LE(p + 32), local = b.readUInt32LE(p + 42)
    const name = b.toString('utf8', p + 46, p + 46 + nl); p += 46 + nl + el + cl
    if (name !== wanted) continue
    if (usize > MAX_TEXT * 4 || local + 30 > b.length || b.readUInt32LE(local) !== 0x04034b50) throw new Error('DOCX main text entry exceeds safe limits')
    const off = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28), data = b.subarray(off, off + csize)
    if (data.length !== csize) throw new Error('Truncated DOCX text entry')
    const out = method === 0 ? data : method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: MAX_TEXT * 4 }) : null
    if (!out || out.length !== usize) throw new Error('Unsupported or invalid DOCX compression')
    return out.toString('utf8')
  }
  throw new Error('DOCX main document text was not found')
}
function docxText(bytes: Buffer) { const xml = zipEntry(bytes, 'word/document.xml'); if (!/^\s*<\?xml|^\s*<w:document/.test(xml)) throw new Error('Invalid DOCX document XML'); return decodeXml(xml).slice(0, MAX_TEXT) }

function pdfText(bytes: Buffer) {
  const raw = bytes.toString('latin1'); if (!raw.startsWith('%PDF-')) throw new Error('Invalid PDF header')
  const chunks: Buffer[] = []; const re = /stream\r?\n/g; let m: RegExpExecArray | null; let inflatedTotal = 0; let attempts = 0
  while (attempts < 400 && (m = re.exec(raw))) {
    attempts++
    const start = m.index + m[0].length
    const marker = /\r?\nendstream(?=\s|$)/g; marker.lastIndex = start; const stop = marker.exec(raw); if (!stop) break
    re.lastIndex = marker.lastIndex
    const end = stop.index
    let data = bytes.subarray(start, end)
    const dict = raw.slice(Math.max(0, m.index - 1200), m.index)
    try { if (/\/FlateDecode\b/.test(dict)) {
      const remaining = MAX_PDF_INFLATED - inflatedTotal
      if (remaining <= 0) break
      data = zlib.inflateSync(data, { maxOutputLength: Math.min(4 * 1024 * 1024, remaining) })
      inflatedTotal += data.length
    } else if (/\/Filter\b/.test(dict)) continue } catch { continue }
    chunks.push(data)
  }
  const text: string[] = []
  let textLength = 0
  for (const chunk of chunks) {
    const s = chunk.toString('latin1'); const token = /\(((?:\\.|[^\\()]){0,100000})\)\s*Tj|\[([^\[\]]{0,1000000})\]\s*TJ/g; let t: RegExpExecArray | null
    while (textLength < MAX_TEXT && (t = token.exec(s))) {
      const vals = t[1] !== undefined ? [t[1]] : Array.from(t[2].matchAll(/\(((?:\\.|[^\\()]){0,100000})\)/g), x => x[1])
      for (const v of vals) { const piece = cleanText(v.slice(0, MAX_TEXT - textLength).replace(/\\([\\()])/g, '$1').replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t').replace(/\\([0-7]{1,3})/g, (_a, n) => String.fromCharCode(parseInt(n, 8)))); if (piece) text.push(piece); textLength += piece.length; if (textLength >= MAX_TEXT) break }
    }
  }
  return { text: text.join('').slice(0, MAX_TEXT), pages: Math.min(10000, (raw.match(/\/Type\s*\/Page\b/g) ?? []).length), streams: chunks.length }
}

export function inspectDocument(cwd: string, name: string) {
  const ext = path.extname(name).toLowerCase(); if (ext !== '.pdf' && ext !== '.docx') throw new Error('Only PDF and DOCX files are supported')
  const { bytes } = safeLocalFile(cwd, name)
  if (ext === '.docx') { const text = docxText(bytes); return { format: 'DOCX', bytes: bytes.length, characters: [...text].length, words: (text.match(/[\p{L}\p{N}]+/gu) ?? []).length } }
  if (ext === '.pdf') { const info = pdfText(bytes); return { format: 'PDF', bytes: bytes.length, pages: info.pages, extractableTextStreams: info.streams } }
  throw new Error('Only PDF and DOCX files are supported')
}
export function extractDocument(cwd: string, name: string) {
  const ext = path.extname(name).toLowerCase(); if (ext !== '.pdf' && ext !== '.docx') throw new Error('Only PDF and DOCX files are supported')
  const { bytes } = safeLocalFile(cwd, name)
  if (ext === '.docx') return docxText(bytes)
  if (ext === '.pdf') { const result = pdfText(bytes); if (!result.text) throw new Error('No supported plain or Flate PDF text operators found; scanned/OCR and complex font encodings are unsupported'); return result.text }
  throw new Error('Only PDF and DOCX files are supported')
}
export function initNeoPiDocuments(pi: any) {
  pi.registerCommand?.('document', { description: 'Owner-local PDF/DOCX inspect or text extraction: /document inspect|extract <workspace-file>', handler: async (args: string, ctx: any) => {
    if (!ctx?.hasUI || typeof ctx.ui?.notify !== 'function') throw new Error('Document viewing requires the local interactive owner')
    const m = /^(inspect|extract)\s+([^\s]+)$/.exec(args.trim())
    if (!m) throw new Error('Usage: /document inspect|extract <relative-file.pdf|relative-file.docx>')
    const result = m[1] === 'inspect' ? inspectDocument(ctx.cwd, m[2]) : extractDocument(ctx.cwd, m[2])
    await ctx.ui.notify(typeof result === 'string' ? result.slice(0, MAX_TEXT) : JSON.stringify(result, null, 2), 'info')
    return result
  } })
}
export default function register(pi: any) { if (!process.env.PI_SUBAGENT_AGENT) initNeoPiDocuments(pi) }
