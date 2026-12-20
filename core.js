/* Norröna Hotel TV – kerne-logik
 * Læser og omnummererer kanallister fra:
 *  - Samsung .zip (2015+, SQLite-databaser i zip)
 *  - LG GlobalClone .TLL (webOS, XML) og webOS 5+ (JSON inde i XML)
 * Princip: KUN kanalnumre ændres. Alt andet i filen bevares byte for byte.
 * Formaterne er dokumenteret i open source-projektet ChanSort (github.com/PredatH0r/ChanSort).
 */
(function (root) {
  'use strict';

  // ---------- byte/tekst-hjælpere ----------
  function bin2str(u8) {
    let s = '';
    const CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return s;
  }
  function str2bin(s) {
    const u8 = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i) & 0xff;
    return u8;
  }
  function utf8OrLatin1(bytes) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (e) { return bin2str(bytes); }
  }
  function cleanName(s) {
    return (s || '').replace(/[\u0000-\u001f\u0080-\u009f]/g, '').replace(/\uFFFD/g, '').trim();
  }
  // DVB-navn (første byte kan angive tegnsæt)
  function decodeDvbName(bytes) {
    if (!bytes || !bytes.length) return '';
    let b = bytes, enc = 'latin1';
    if (b[0] < 0x20) {
      if (b[0] === 0x15) enc = 'utf8';
      if (b[0] === 0x10) b = b.subarray(3); else b = b.subarray(1);
    }
    let end = b.indexOf(0); if (end >= 0) b = b.subarray(0, end);
    return cleanName(enc === 'utf8' ? utf8OrLatin1(b) : bin2str(b));
  }
  function hexToBytes(h) {
    h = (h || '').replace(/[^0-9a-fA-F]/g, '');
    const out = new Uint8Array(h.length >> 1);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
    return out;
  }
  function xmlUnescape(s) {
    return s.replace(/&(amp|lt|gt|quot|apos|#x[0-9a-fA-F]+|#\d+);/g, (m, e) => {
      if (e === 'amp') return '&'; if (e === 'lt') return '<'; if (e === 'gt') return '>';
      if (e === 'quot') return '"'; if (e === 'apos') return "'";
      if (e[1] === 'x') return String.fromCharCode(parseInt(e.slice(2), 16));
      return String.fromCharCode(parseInt(e.slice(1), 10));
    });
  }
  const RADIO_TYPES = [0x02, 0x0A];

  const SOURCE_NAMES = { cable: 'Kabel', antenna: 'Antenne', sat: 'Satellit', ip: 'Internet (IP)', analog: 'Analog' };

  // ---------- LG GlobalClone XML (webOS 1–4) ----------
  function loadLgXml(fileName, u8) {
    const s = bin2str(u8);
    const model = (s.match(/<ModelName[^>]*>([^<]*)</) || [])[1] || '';
    const chStart = s.indexOf('<CHANNEL>');
    const chEnd = s.indexOf('</CHANNEL>', chStart);
    if (chStart < 0 || chEnd < 0) throw new Error('Filen indeholder ingen kanalliste (<CHANNEL> mangler).');
    const items = [];
    const secRe = /<(ATV|DTV)>([\s\S]*?)<\/\1>/g;
    secRe.lastIndex = chStart;
    let sec;
    while ((sec = secRe.exec(s)) && sec.index < chEnd) {
      const analog = sec[1] === 'ATV';
      const base = sec.index + sec[1].length + 2;
      const itemRe = /<ITEM>([\s\S]*?)<\/ITEM>/g;
      let m;
      while ((m = itemRe.exec(sec[2]))) {
        const f = {};
        const fr = /<(\w+)[^>]*>([^<]*)<\/\1>/g; let x;
        while ((x = fr.exec(m[1]))) if (!(x[1] in f)) f[x[1]] = x[2];
        items.push({ analog, start: base + m.index, end: base + m.index + m[0].length, f });
      }
    }
    const lists = {};
    for (const it of items) {
      const f = it.f;
      const pr = parseInt(f.prNum, 10);
      if (isNaN(pr) || pr === -1 || f.isDeleted === '1') continue;
      const st = parseInt(f.serviceType, 10);
      const radio = !it.analog && (((pr & 0x4000) !== 0) || RADIO_TYPES.includes(st));
      const srcIdx = parseInt(f.sourceIndex, 10);
      const src = it.analog ? 'analog' : srcIdx === 2 ? 'cable' : srcIdx === 7 ? 'sat' : 'antenna';
      let name = '';
      if (f.hexVchName && f.hexVchName.trim()) name = decodeDvbName(hexToBytes(f.hexVchName));
      if (!name && f.vchName) name = cleanName(utf8OrLatin1(str2bin(xmlUnescape(f.vchName))));
      const key = src + (radio ? '-radio' : '-tv');
      if (!lists[key]) lists[key] = { id: key, source: src, radio, title: SOURCE_NAMES[src] + (radio ? ' – Radio' : ' – TV'), channels: [] };
      const hid = f.isSkipped === '1' || f.isInvisable === '1';
      lists[key].channels.push({ name: name || '(uden navn)', oldNr: pr & 0x3FFF, radio, hidden: hid, _oldHidden: hid, _it: it });
    }
    const out = Object.values(lists);
    out.forEach(l => l.channels.sort((a, b) => a.oldNr - b.oldNr));
    return {
      brand: 'LG', format: 'LG webOS GlobalClone (XML)', model, fileName, lists: out,
      async save() {
        const edits = [];
        for (const l of out) for (const c of l.channels) {
          const nrCh = c.newNr != null && c.newNr !== c.oldNr, hidCh = !!c.hidden !== !!c._oldHidden;
          if (!nrCh && !hidCh) continue;
          let t = s.substring(c._it.start, c._it.end);
          if (nrCh) {
            const nr = c.newNr | (c.radio ? 0x4000 : 0);
            t = t.replace(/(<prNum[^>]*>)[^<]*(<\/prNum>)/, '$1' + nr + '$2');
            t = t.replace(/(<isUserSelCHNo[^>]*>)[^<]*(<\/isUserSelCHNo>)/, '$11$2');
          }
          if (hidCh) {
            const v = c.hidden ? '1' : '0';
            t = t.replace(/(<isSkipped[^>]*>)[^<]*(<\/isSkipped>)/, '$1' + v + '$2');
            t = t.replace(/(<isInvisable[^>]*>)[^<]*(<\/isInvisable>)/, '$1' + v + '$2');
          }
          edits.push({ start: c._it.start, end: c._it.end, text: t });
        }
        edits.sort((a, b) => b.start - a.start);
        let r = s;
        for (const e of edits) r = r.substring(0, e.start) + e.text + r.substring(e.end);
        return { bytes: str2bin(r), fileName, changed: edits.length };
      }
    };
  }

  // ---------- LG webOS 5+ (JSON i <legacybroadcast>) ----------
  // Finder top-level nøgler i et JSON-objekt (tekst) og returnerer værdiernes placering.
  function topLevelValueSpans(t) {
    const spans = {};
    let depth = 0, i = 0, inStr = false, strStart = -1, lastKey = null, expectValue = false;
    for (; i < t.length; i++) {
      const c = t[i];
      if (inStr) {
        if (c === '\\') { i++; continue; }
        if (c === '"') {
          inStr = false;
          if (depth === 1 && !expectValue) lastKey = t.substring(strStart + 1, i);
          else if (depth === 1 && expectValue) { spans[lastKey] = [strStart, i + 1]; expectValue = false; }
        }
        continue;
      }
      if (c === '"') { inStr = true; strStart = i; continue; }
      if (c === '{' || c === '[') {
        if (depth === 1 && expectValue) { spans[lastKey] = [i, -1]; spans[lastKey]._d = depth; }
        depth++; continue;
      }
      if (c === '}' || c === ']') {
        depth--;
        if (depth === 1 && expectValue && spans[lastKey] && spans[lastKey][1] === -1) { spans[lastKey][1] = i + 1; expectValue = false; }
        continue;
      }
      if (depth !== 1) continue;
      if (c === ':') { expectValue = true; continue; }
      if (c === ',') { expectValue = false; continue; }
      if (expectValue && !/\s/.test(c)) {
        let j = i; while (j < t.length && !/[,}\s]/.test(t[j])) j++;
        spans[lastKey] = [i, j]; expectValue = false; i = j - 1;
      }
    }
    return spans;
  }

  function loadLgJson(fileName, u8) {
    const s = bin2str(u8);
    const model = (s.match(/<ModelName[^>]*>([^<]*)</) || [])[1] || '';
    const lb = s.indexOf('<legacybroadcast>');
    const lbEnd = s.indexOf('</legacybroadcast>', lb);
    const cl = s.indexOf('"channelList":[', lb);
    if (lb < 0 || lbEnd < 0 || cl < 0 || cl > lbEnd) throw new Error('Filen indeholder ingen kanalliste (channelList mangler).');
    // gå objekterne i channelList igennem
    const objs = [];
    let i = cl + '"channelList":['.length, depth = 0, inStr = false, start = -1;
    for (; i < lbEnd; i++) {
      const c = s[i];
      if (inStr) { if (c === '\\') i++; else if (c === '"') inStr = false; continue; }
      if (c === '"') { inStr = true; continue; }
      if (c === '{' || c === '[') { if (depth === 0) start = i; depth++; continue; }
      if (c === '}' || c === ']') {
        if (depth === 0) break; // slut på channelList
        depth--; if (depth === 0) objs.push([start, i + 1]);
      }
    }
    const lists = {};
    for (const [a, b] of objs) {
      const raw = s.substring(a, b);
      let o; try { o = JSON.parse(xmlUnescape(raw)); } catch (e) { continue; }
      const sIdx = String(o.sourceIndex || '');
      let src = null;
      if (sIdx === 'SATELLITE DIGITAL') src = 'sat';
      else if (sIdx === 'CABLE DIGITAL') src = 'cable';
      else if (sIdx.includes('ANTENNA DIGITAL')) src = 'antenna';
      else if (sIdx.includes('ANALOG')) src = 'analog';
      if (!src || o.deleted === true) continue;
      const major = parseInt(o.majorNumber, 10);
      if (isNaN(major)) continue;
      const radio = (major & 0x4000) !== 0;
      let name = o.channelName ? cleanName(utf8OrLatin1(str2bin(o.channelName))) : '';
      if (!name && o.chNameBase64) { try { name = decodeDvbName(str2bin(atob(o.chNameBase64))); } catch (e) {} }
      const key = src + (radio ? '-radio' : '-tv');
      if (!lists[key]) lists[key] = { id: key, source: src, radio, title: SOURCE_NAMES[src] + (radio ? ' – Radio' : ' – TV'), channels: [] };
      const hid = o.skipped === true || o.Invisible === true;
      lists[key].channels.push({ name: name || '(uden navn)', oldNr: major & 0x3FFF, radio, hidden: hid, _oldHidden: hid, _span: [a, b] });
    }
    const out = Object.values(lists);
    out.forEach(l => l.channels.sort((x, y) => x.oldNr - y.oldNr));
    return {
      brand: 'LG', format: 'LG webOS 5+ (JSON)', model, fileName, lists: out, warnWebOs5: true,
      async save() {
        const edits = [];
        for (const l of out) for (const c of l.channels) {
          const nrCh = c.newNr != null && c.newNr !== c.oldNr, hidCh = !!c.hidden !== !!c._oldHidden;
          if (!nrCh && !hidCh) continue;
          const [a, b] = c._span;
          let t = s.substring(a, b);
          const sp = topLevelValueSpans(t);
          const rep = [];
          if (nrCh) {
            if (sp.majorNumber) rep.push([sp.majorNumber, String(c.newNr | (c.radio ? 0x4000 : 0))]);
            if (sp.userEditChNumber) rep.push([sp.userEditChNumber, 'true']);
            if (sp.userSelCHNo) rep.push([sp.userSelCHNo, 'true']);
          }
          if (hidCh) {
            if (sp.skipped) rep.push([sp.skipped, c.hidden ? 'true' : 'false']);
            if (sp.Invisible) rep.push([sp.Invisible, c.hidden ? 'true' : 'false']);
          }
          rep.sort((x, y) => y[0][0] - x[0][0]);
          for (const [[p, q], v] of rep) t = t.substring(0, p) + v + t.substring(q);
          edits.push({ start: a, end: b, text: t });
        }
        edits.sort((x, y) => y.start - x.start);
        let r = s;
        for (const e of edits) r = r.substring(0, e.start) + e.text + r.substring(e.end);
        return { bytes: str2bin(r), fileName, changed: edits.length };
      }
    };
  }


  // ---------- zip-hoveder: kopiér tv'ets originale felter (dato, version, flag) ----------
  function zipCentral(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let e = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) return [];
    const n = dv.getUint16(e + 10, true); let off = dv.getUint32(e + 16, true);
    const out = [];
    for (let k = 0; k < n && dv.getUint32(off, true) === 0x02014b50; k++) {
      const nl = dv.getUint16(off + 28, true), xl = dv.getUint16(off + 30, true), cl = dv.getUint16(off + 32, true);
      out.push({ cd: off, name: bin2str(u8.subarray(off + 46, off + 46 + nl)), made: dv.getUint16(off + 4, true), need: dv.getUint16(off + 6, true),
        flags: dv.getUint16(off + 8, true), time: dv.getUint16(off + 12, true), date: dv.getUint16(off + 14, true), lh: dv.getUint32(off + 42, true) });
      off += 46 + nl + xl + cl;
    }
    return out;
  }
  function copyZipHeaders(orig, out) {
    const src = new Map(zipCentral(orig).map(x => [x.name, x]));
    const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
    for (const x of zipCentral(out)) {
      const o = src.get(x.name); if (!o) continue;
      const flags = (o.flags & ~0x0008) | (x.flags & 0x0008);
      dv.setUint16(x.cd + 4, o.made, true); dv.setUint16(x.cd + 6, o.need, true); dv.setUint16(x.cd + 8, flags, true);
      dv.setUint16(x.cd + 12, o.time, true); dv.setUint16(x.cd + 14, o.date, true);
      if (dv.getUint32(x.lh, true) === 0x04034b50) {
        dv.setUint16(x.lh + 4, o.need, true); dv.setUint16(x.lh + 6, flags, true);
        dv.setUint16(x.lh + 10, o.time, true); dv.setUint16(x.lh + 12, o.date, true);
      }
    }
    return out;
  }


  // Bygger zip'en om ved at kopiere tv'ets originale bytes for alle filer, der ikke er ændret.
  // Kun de ændrede filer pakkes på ny. Rækkefølge, navne, datoer og flag bevares.
  async function rebuildZip(orig, repl, JSZip) {
    const dv = new DataView(orig.buffer, orig.byteOffset, orig.byteLength);
    let e = -1;
    for (let i = orig.length - 22; i >= Math.max(0, orig.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) return null;
    const n = dv.getUint16(e + 10, true); let off = dv.getUint32(e + 16, true);
    const ents = [];
    for (let k = 0; k < n; k++) {
      if (dv.getUint32(off, true) !== 0x02014b50) return null;
      const nl = dv.getUint16(off + 28, true), xl = dv.getUint16(off + 30, true), cl = dv.getUint16(off + 32, true);
      const flags = dv.getUint16(off + 8, true);
      if (flags & 0x0009) return null; // data descriptor eller kryptering: brug fallback
      ents.push({ cd: orig.subarray(off, off + 46 + nl + xl + cl), name: bin2str(orig.subarray(off + 46, off + 46 + nl)),
        lh: dv.getUint32(off + 42, true), csize: dv.getUint32(off + 20, true) });
      off += 46 + nl + xl + cl;
    }
    const parts = []; let pos = 0; const cds = [];
    for (const en of ents) {
      if (dv.getUint32(en.lh, true) !== 0x04034b50) return null;
      const lnl = dv.getUint16(en.lh + 26, true), lxl = dv.getUint16(en.lh + 28, true);
      const hdrLen = 30 + lnl + lxl;
      const cd = new Uint8Array(en.cd); const cdv = new DataView(cd.buffer);
      const newOff = pos;
      if (repl.has(en.name)) {
        const tmp = new JSZip(); tmp.file('x', repl.get(en.name), { binary: true });
        const z = await tmp.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 9 } });
        const zv = new DataView(z.buffer, z.byteOffset, z.byteLength);
        const crc = zv.getUint32(14, true), cs = zv.getUint32(18, true), us = zv.getUint32(22, true);
        const data = z.subarray(30 + zv.getUint16(26, true) + zv.getUint16(28, true), 30 + zv.getUint16(26, true) + zv.getUint16(28, true) + cs);
        const lh = new Uint8Array(orig.subarray(en.lh, en.lh + hdrLen)); const lv = new DataView(lh.buffer);
        lv.setUint16(8, 8, true); lv.setUint32(14, crc, true); lv.setUint32(18, cs, true); lv.setUint32(22, us, true);
        cdv.setUint16(10, 8, true); cdv.setUint32(16, crc, true); cdv.setUint32(20, cs, true); cdv.setUint32(24, us, true);
        parts.push(lh, data); pos += lh.length + data.length;
      } else {
        const chunk = orig.subarray(en.lh, en.lh + hdrLen + en.csize);
        parts.push(chunk); pos += chunk.length;
      }
      cdv.setUint32(42, newOff, true); cds.push(cd);
    }
    const cdStart = pos; for (const c of cds) { parts.push(c); pos += c.length; }
    const eocd = new Uint8Array(orig.subarray(e)); const ev = new DataView(eocd.buffer);
    ev.setUint32(12, pos - cdStart, true); ev.setUint32(16, cdStart, true);
    parts.push(eocd); pos += eocd.length;
    const out = new Uint8Array(pos); let p = 0; for (const x of parts) { out.set(x, p); p += x.length; }
    return out;
  }

  // ---------- Samsung .zip (2015+) ----------
  function decodeSamsungName(bytes) {
    if (!bytes || !bytes.length) return '';
    let even0 = 0, odd0 = 0, hi = 0;
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      if (bytes[i] === 0) even0++; if (bytes[i + 1] === 0) odd0++;
      if (bytes[i] >= 128) hi++; if (bytes[i + 1] >= 128) hi++;
    }
    if (hi + 1 >= bytes.length) { // UTF16 pakket i UTF8 ("1242"-format)
      const o = [];
      for (let i = 0; i < bytes.length; i++) {
        const b0 = bytes[i];
        if (b0 > 0xF7) continue;
        if (b0 >= 0xE0) {
          const b1 = bytes[i + 1] || 0; let b2 = bytes[i + 2] || 0;
          if ((b2 & 0xC0) !== 0x80) { b2 = 0; i--; }
          const c1 = ((b0 & 0x0F) << 4) | ((b1 & 0x3C) >> 2), c2 = ((b1 & 0x03) << 6) | (b2 & 0x3F);
          if (!(c1 === 0xFF && c2 === 0xFD)) { o.push(c1, c2); } i += 2;
        } else if (b0 >= 0xC0) { const b1 = bytes[i + 1] || 0; o.push(((b0 & 0x0F) << 4) | ((b1 & 0x3C) >> 2), 0); i++; }
        else if (b0 < 0x80) o.push(b0, 0);
      }
      return cleanName(new TextDecoder('utf-16le').decode(new Uint8Array(o)));
    }
    const enc = even0 >= odd0 ? 'utf-16be' : 'utf-16le';
    return cleanName(new TextDecoder(enc).decode(bytes.length % 2 ? bytes.subarray(0, bytes.length - 1) : bytes));
  }

  async function loadSamsungZip(fileName, u8, deps) {
    const zip = await deps.JSZip.loadAsync(u8);
    const entries = [];
    zip.forEach((path, e) => { if (!e.dir) entries.push(e); });
    const dbs = [];
    let model = '';
    const m = fileName.match(/Channel_list_([^_]+?)(?:_\d+)?\.zip$/i) || fileName.match(/channel_list_(.+)\.zip$/i);
    if (m) model = m[1];
    for (const e of entries) {
      const base = e.name.split('/').pop();
      if (base.includes('.') || base.startsWith('vconf_') || base.endsWith('-shm') || base.endsWith('-wal')) continue;
      const bytes = await e.async('uint8array');
      if (bin2str(bytes.subarray(0, 15)) !== 'SQLite format 3') continue;
      let db;
      try { db = new deps.SQL.Database(bytes); } catch (err) { continue; }
      const tables = (db.exec("select name from sqlite_master where type='table'")[0] || { values: [] }).values.map(v => String(v[0]).toUpperCase());
      let table = null, src = null;
      if (tables.includes('CHNL') && tables.includes('SRV')) {
        if (tables.includes('SRV_DVB')) table = 'SRV_DVB';
        else if (tables.includes('SRV_ANL')) { table = 'SRV_ANL'; src = 'analog'; }
        else if (tables.includes('SRV_IP')) { table = 'SRV_IP'; src = 'ip'; }
      }
      if (!table) { db.close(); continue; }
      try { db.run('REINDEX'); } catch (err) {}
      const q = (withElim) => db.exec(
        'select cast(SRV.srvId as text), major, srvType, cast(srvName as blob), chType, ' + (withElim ? 'elim' : '0') + ', ifnull(SRV.hidden,0), ifnull(SRV.numSel,1)' +
        ' from ' + table + ' inner join SRV on SRV.srvId=' + table + '.srvId inner join CHNL on CHNL.chId=SRV.chId');
      let res; try { res = q(true); } catch (err) { res = q(false); }
      const rows = (res[0] || { values: [] }).values;
      const seen = new Set();
      const chans = [];
      let chType = null;
      for (const r of rows) {
        const [id, major, srvType, nameBlob, ct, elim, hidden, numSel] = r;
        if (elim) continue;
        if (seen.has(id)) continue; seen.add(id);
        if (major === -1 || major == null) continue;
        chType = ct;
        const hid = !!Number(hidden) || !Number(numSel);
        chans.push({ name: decodeSamsungName(nameBlob) || '(uden navn)', oldNr: Number(major), radio: RADIO_TYPES.includes(Number(srvType)), hidden: hid, _oldHidden: hid, _id: id });
      }
      if (!src) src = chType === 4 || chType === 3 ? 'cable' : chType === 7 ? 'sat' : 'antenna';
      chans.sort((a, b) => a.oldNr - b.oldNr);
      const srvCols = ((db.exec('pragma table_info(SRV)')[0] || { values: [] }).values).map(v => String(v[1]));
      dbs.push({ entry: e, db, srvCols, list: { id: 'sam-' + base, source: src, radio: false, title: SOURCE_NAMES[src] + ' (' + base + ')', channels: chans } });
    }
    if (!dbs.length) throw new Error('Zip-filen indeholder ingen Samsung-kanalliste.');
    const lists = dbs.map(d => d.list).filter(l => l.channels.length);
    return {
      brand: 'Samsung', format: 'Samsung .zip (2015+)', model, fileName, lists,
      async save() {
        let changed = 0;
        const newBytes = new Map();
        for (const d of dbs) {
          let any = false;
          const stmt = d.db.prepare('update SRV set major=? where srvId=cast(? as integer)');
          const hidSet = ['hidden', 'hideGuide'].filter(x => d.srvCols.includes(x)).map(x => x + '=@h');
          if (d.srvCols.includes('numSel')) hidSet.push('numSel=@n');
          const stmtH = hidSet.length ? d.db.prepare('update SRV set ' + hidSet.join(',') + ' where srvId=cast(@id as integer)') : null;
          for (const c of d.list.channels) {
            if (stmtH && !!c.hidden !== !!c._oldHidden) {
              stmtH.run({ '@h': c.hidden ? 1 : 0, '@n': c.hidden ? 0 : 1, '@id': String(c._id) });
              if (d.db.getRowsModified() !== 1) throw new Error('Kunne ikke skjule kanal ' + c.name + ' – filen er ikke ændret.');
              any = true; if (c.newNr == null || c.newNr === c.oldNr) changed++;
            }
            if (c.newNr == null || c.newNr === c.oldNr) continue;
            stmt.run([c.newNr, String(c._id)]);
            if (d.db.getRowsModified() !== 1) throw new Error('Kunne ikke opdatere kanal ' + c.name + ' – filen er ikke ændret.');
            any = true; changed++;
          }
          stmt.free(); if (stmtH) stmtH.free();
          if (any) { try { d.db.run('REINDEX'); } catch (e) {} newBytes.set(d.entry.name, d.db.export()); }
        }
        let bytes = await rebuildZip(u8, newBytes, deps.JSZip);
        if (!bytes) {
          const out = new deps.JSZip();
          for (const e of entries) {
            const data = newBytes.has(e.name) ? newBytes.get(e.name) : await e.async('uint8array');
            out.file(e.name, data, { date: e.date, binary: true });
          }
          bytes = copyZipHeaders(u8, await out.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 6 } }));
        }
        return { bytes, fileName, changed };
      }
    };
  }

  // ---------- genkend og indlæs ----------
  async function load(fileName, u8, deps) {
    const head = bin2str(u8.subarray(0, 4));
    if (head === 'PK\u0003\u0004') return loadSamsungZip(fileName, u8, deps);
    const txt = bin2str(u8.subarray(0, Math.min(u8.length, 4096)));
    if (txt.includes('<TLLDATA>') || /^\s*(\uFEFF|\xEF\xBB\xBF)?\s*</.test(txt)) {
      const all = bin2str(u8);
      if (all.includes('<legacybroadcast>')) return loadLgJson(fileName, u8);
      if (all.includes('<TLLDATA>')) return loadLgXml(fileName, u8);
    }
    if (/\.scm$/i.test(fileName)) throw new Error('Det er en ældre Samsung-fil (.scm, før 2015). Den understøttes ikke her.');
    if (/\.tll$/i.test(fileName)) throw new Error('Det er en ældre LG-fil (binær .TLL, før webOS). Den understøttes ikke her.');
    throw new Error('Filtypen blev ikke genkendt. Vælg den fil, tv\'et lagde på USB-nøglen.');
  }

  // ---------- sortering ----------
  function norm(s) { return (s || '').toLowerCase().replace(/[^a-z0-9æøåäöüéþðí]/g, ''); }
  function normNoHd(s) { return norm((s || '').replace(/[\s\-_.]*(uhd|4k|fhd|hd\+?|sd)\s*$/i, '')); }
  // Lægger kanaler fra skabelonen øverst (i skabelonens rækkefølge), resten bagefter i nuværende rækkefølge.
  function applyTemplate(channels, templateLines) {
    const lines = templateLines.map(x => x.trim()).filter(Boolean);
    const used = new Set();
    const first = [];
    const matched = [];
    for (const line of lines) {
      const n = norm(line), nh = normNoHd(line);
      let hit = channels.filter(c => !used.has(c) && norm(c.name) === n);
      if (!hit.length) hit = channels.filter(c => !used.has(c) && normNoHd(c.name) === nh && nh);
      if (hit.length) { const c = hit[0]; used.add(c); first.push(c); matched.push(line); }
    }
    const rest = channels.filter(c => !used.has(c));
    return { order: first.concat(rest), matched, missing: lines.filter(l => !matched.includes(l)) };
  }
  // Opsætning: { order:[navne], hidden:[navne] }. Skjulte kanaler lægges bagerst.
  function applyProfile(channels, profile) {
    const r = applyTemplate(channels, profile.order || []);
    const hid = (profile.hidden || []).map(x => x.trim()).filter(Boolean);
    const hidN = new Set(hid.map(norm));
    let hiddenCount = 0;
    if (profile.hidden) for (const c of r.order) { c.hidden = hidN.has(norm(c.name)); if (c.hidden) hiddenCount++; }
    r.order = r.order.filter(c => !c.hidden).concat(r.order.filter(c => c.hidden));
    r.hiddenCount = hiddenCount;
    return r;
  }
  function renumber(channels, startAt) {
    channels.forEach((c, i) => { c.newNr = (startAt || 1) + i; });
  }

  root.TVCore = { load, applyTemplate, applyProfile, renumber, _topLevelValueSpans: topLevelValueSpans };
})(typeof window !== 'undefined' ? window : globalThis);
