import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { initNeoPiDocuments, inspectDocument, extractDocument } from '../engine/extensions/neopi-documents.ts'

function makeZip(name, text) {
  const data = zlib.deflateRawSync(Buffer.from(text)), file = Buffer.from(name), local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(Buffer.byteLength(text), 22); local.writeUInt16LE(file.length, 26)
  const entry = Buffer.concat([local, file, data]), central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(Buffer.byteLength(text), 24); central.writeUInt16LE(file.length, 28); central.writeUInt32LE(0, 42)
  const directory = Buffer.concat([central, file]), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(entry.length, 16)
  return Buffer.concat([entry, directory, end])
}
function makePdf() {
  const stream = zlib.deflateSync(Buffer.from('BT (Synthetic PDF text) Tj ET'))
  return Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n2 0 obj << /Length '+stream.length+' /Filter /FlateDecode >> stream\n'), stream, Buffer.from('\nendstream\n%%EOF')])
}

test('owner-local document command inspects and extracts synthetic DOCX and PDF without model tools', async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-documents-'))
  try {
    fs.writeFileSync(path.join(cwd, 'sample.docx'), makeZip('word/document.xml', '<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>Hello\u001b[31m &amp; world\u0001</w:t></w:r></w:p></w:body></w:document>'))
    fs.writeFileSync(path.join(cwd, 'sample.pdf'), makePdf())
    assert.match(extractDocument(cwd, 'sample.docx'), /Hello & world/)
    assert.deepEqual(inspectDocument(cwd, 'sample.pdf'), { format: 'PDF', bytes: fs.statSync(path.join(cwd, 'sample.pdf')).size, pages: 1, extractableTextStreams: 1 })
    assert.match(extractDocument(cwd, 'sample.pdf'), /Synthetic PDF text/)
    const commands = new Map(), tools = []
    initNeoPiDocuments({ registerCommand: (n, v) => commands.set(n, v), registerTool: t => tools.push(t) })
    assert.deepEqual(tools, [])
    let notified = ''
    const ctx = { cwd, hasUI: true, ui: { notify: value => { notified = value } } }
    assert.match(await commands.get('document').handler('extract sample.docx', ctx), /Hello/)
    assert.match(notified, /Hello/)
    await assert.rejects(() => commands.get('document').handler('extract sample.docx', { ...ctx, hasUI: false }), /interactive owner/)
    await assert.rejects(() => commands.get('document').handler('extract sample.docx', { cwd, hasUI: true, ui: {} }), /interactive owner/)
    assert.throws(() => inspectDocument(cwd, '../sample.pdf'), /inside the current workspace/)
    assert.throws(() => inspectDocument(cwd, 'sample:stream.pdf'), /relative file name/)
    assert.throws(() => inspectDocument(cwd, 'sample\n.pdf'), /relative file name/)
    assert.throws(() => inspectDocument(cwd, 'sample.txt'), /Only PDF and DOCX/)
    const outside = path.join(path.dirname(cwd), 'outside.docx'); fs.writeFileSync(outside, makeZip('word/document.xml', '<w:document/>'))
    try { fs.symlinkSync(outside, path.join(cwd, 'linked.docx')); assert.throws(() => extractDocument(cwd, 'linked.docx'), /regular, unlinked/) } catch (e) { if (!['EPERM', 'EACCES'].includes(e.code)) throw e }
    fs.rmSync(outside, { force: true })
  } finally { fs.rmSync(cwd, { recursive: true, force: true }) }
})

test('document extraction rejects malformed archives and unsupported PDF text operators', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'neopi-documents-bad-'))
  try {
    fs.writeFileSync(path.join(cwd, 'bad.docx'), Buffer.from('not a zip'))
    fs.writeFileSync(path.join(cwd, 'image.pdf'), Buffer.from('%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n%%EOF'))
    assert.throws(() => extractDocument(cwd, 'bad.docx'), /ZIP directory/)
    assert.throws(() => extractDocument(cwd, 'image.pdf'), /No supported/)
  } finally { fs.rmSync(cwd, { recursive: true, force: true }) }
})
