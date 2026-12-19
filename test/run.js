const fs = require('fs');
const path = require('path');
const JSZip = require('jszip');
const initSqlJs = require('sql.js');
require('../core.js');
const TV = globalThis.TVCore;

// Kør: git clone https://github.com/PredatH0r/ChanSort og sæt CHANSORT=sti/til/ChanSort/source
const T = (process.env.CHANSORT || './ChanSort/source').replace(/\/?$/, '/');
const files = [
  T + 'Test.Loader.LG/GlobalClone/GlobalClone00001.TLL',
  T + 'Test.Loader.LG/GlobalClone/GlobalClone00002.TLL',
  T + 'Test.Loader.LG/GlobalClone/GlobalClone00003.TLL',
  T + 'Test.Loader.LG/GlobalClone/GlobalClone00201.TLL',
  ...fs.readdirSync(T + 'Test.Loader.Samsung/Zip/TestFiles').map(f => T + 'Test.Loader.Samsung/Zip/TestFiles/' + f),
];

(async () => {
  const SQL = await initSqlJs();
  const deps = { JSZip, SQL };
  let fail = 0;
  for (const f of files) {
    const u8 = new Uint8Array(fs.readFileSync(f));
    const name = path.basename(f);
    const m = await TV.load(name, u8, deps);
    console.log(`\n== ${name}: ${m.format} model=${m.model}`);
    for (const l of m.lists) console.log(`  ${l.title}: ${l.channels.length} kanaler, fx: ${l.channels.slice(0, 4).map(c => c.oldNr + ' ' + c.name).join(' | ')}`);
    // sortér hver liste A-Å, med skabelon øverst
    const expect = {};
    for (const l of m.lists) {
      const sorted = [...l.channels].sort((a, b) => a.name.localeCompare(b.name));
      const tpl = TV.applyTemplate(sorted, ['Das Erste HD', 'ZDF', 'ORF2', 'rtl', 'nonexistent']);
      tpl.order.forEach((c, i) => { if (i % 7 === 3) c.hidden = !c.hidden; });
      TV.renumber(tpl.order, 1);
      l.channels = tpl.order;
      expect[l.id + 'H'] = tpl.order.map(c => !!c.hidden);
      expect[l.id] = tpl.order.map(c => c.name);
      if (l === m.lists[0]) console.log('  skabelon ramte:', tpl.matched, 'mangler:', tpl.missing);
    }
    const r = await m.save();
    console.log(`  gemt: ${r.changed} ændringer, ${u8.length} -> ${r.bytes.length} bytes`);
    // genindlæs og tjek
    const m2 = await TV.load(name, r.bytes, deps);
    for (const l of m2.lists) {
      const got = l.channels.map(c => c.name);
      const exp = expect[l.id];
      const numsOk = l.channels.every((c, i) => c.oldNr === i + 1) && JSON.stringify(l.channels.map(c => !!c.hidden)) === JSON.stringify(expect[l.id + 'H']);
      const ok = exp && JSON.stringify(got) === JSON.stringify(exp) && numsOk;
      if (!ok) { fail++; console.log(`  FEJL i ${l.title}`, got.slice(0, 5), exp && exp.slice(0, 5)); }
    }
    // byte-diff for tekstformater: kun tal-felter må ændres
    if (m.brand === 'LG') {
      const a = Buffer.from(u8).toString('latin1'), b = Buffer.from(r.bytes).toString('latin1');
      if (m.format.includes('XML')) {
        const la = a.split('\n'), lb = b.split('\n');
        if (la.length !== lb.length) { fail++; console.log('  FEJL linjeantal'); }
        const bad = la.filter((x, i) => x !== lb[i] && !/^<(prNum|isUserSelCHNo|isSkipped|isInvisable)>/.test(x));
        console.log('  ændrede linjer:', la.filter((x, i) => x !== lb[i]).length, 'uventede:', bad.length);
        if (bad.length) { fail++; console.log(bad.slice(0, 3)); }
      } else {
        const strip = s => s.replace(/"(majorNumber|userEditChNumber|userSelCHNo|skipped|Invisible)":[^,}]+/g, '"$1":X');
        const same = strip(a) === strip(b);
        console.log('  kun majorNumber/userEdit/userSel ændret:', same);
        if (!same) fail++;
      }
    } else {
      // Samsung: sammenlign alle tabeller undtagen SRV.major
      const z1 = await JSZip.loadAsync(u8), z2 = await JSZip.loadAsync(r.bytes);
      const n1 = Object.keys(z1.files).sort(), n2 = Object.keys(z2.files).sort();
      if (JSON.stringify(n1) !== JSON.stringify(n2)) { fail++; console.log('  FEJL filnavne', n1, n2); }
      for (const n of n1) {
        const b1 = await z1.file(n).async('uint8array'), b2 = await z2.file(n).async('uint8array');
        if (Buffer.compare(Buffer.from(b1), Buffer.from(b2)) === 0) continue;
        const d1 = new SQL.Database(b1), d2 = new SQL.Database(b2);
        const tabs = d1.exec("select name from sqlite_master where type='table'")[0].values.map(v => v[0]);
        let diffs = 0;
        for (const t of tabs) {
          const cols = d1.exec(`pragma table_info(${t})`)[0].values.map(v => v[1]).filter(c => !(t.toUpperCase() === 'SRV' && ['major','hidden','hideGuide','numSel'].includes(c)));
          const sel = `select ${cols.map(c => `quote("${c}")`).join('||\',\'||')} from ${t} order by rowid`;
          const x = JSON.stringify(d1.exec(sel)), y = JSON.stringify(d2.exec(sel));
          if (x !== y) { diffs++; console.log('  FEJL tabel ændret:', n, t); }
        }
        const enc1 = d1.exec('pragma encoding')[0].values[0][0], enc2 = d2.exec('pragma encoding')[0].values[0][0];
        console.log(`  ${n}: db ændret, andre tabeller uændrede: ${diffs === 0}, encoding ${enc1}->${enc2}`);
        if (diffs || enc1 !== enc2) fail++;
      }
    }
  }
  console.log(fail ? `\n${fail} FEJL` : '\nALLE TESTS OK');
})().catch(e => { console.error(e); process.exit(1); });
