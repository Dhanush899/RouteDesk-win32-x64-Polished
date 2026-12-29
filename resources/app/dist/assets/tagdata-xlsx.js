/* Pump Data - TD workbook (.xlsx) export, laid out like a KAVACH TD workbook: sheets Header, GEN_TAGINFO,
   AL_TAGINFO, JN_TAGINFO and LG_TAGINFO with the same columns, filled from the KAVACH calculation of the open layout
   (a main row and a duplicate row for every tag, Page#X, Page#Y and CRC). */
(function () {
  const LAYOUT = {"GEN_TAGINFO": {"groups": [["A1:F1", "Normal Tags"], ["G1:J1", "Nominal Dir"], ["K1:N1", "Reverse"], ["P1:R1", "Generated Data"]], "headers": ["Type of Tag", "Version", "TCAS UID", "Abs location meters", "Inline - 0\n s/g in nominal - 1                       s/g in reverse - 2           Turnout - 3                          Exit in nominal - 4               Exit in reverse - 5         Adjustment -  6            junction - 7                         Tag Placement", "0-Main tag\n1-Dup tag", "com required   0-required            1-not required", "Tin", "Station Id", "SECTION         0-station\n1-absolute\n2-autoblock\n3-virtual block", "com required   0-required            1-not required", "Tin", "Station Id", "SECTION                       0-station\n1-absolute\n2-autoblock\n3-virtual block", null, "Page#X", "Page#Y", "CRC"], "widths": [8.29, 8.43, 9.29, 12.43, 28.43, 10.43, 12.0, 7.29, 8.57, 15.0, 13.43, 6.71, 13.29, 14.57, 6.57, 17.29, 13.0, 9.0], "row2": 92.25, "freeze": "D3"}, "AL_TAGINFO": {"groups": [["A1:L1", "Adjacent-Line Tags"], ["N1:P1", "Generated Data"]], "headers": ["Type \nof Tag", "Version", "Tag ID", "Abs location \nIn meters", "Tin in \nNominal", "Tin in \nReverse", "Adjacent \nLine-1 TIN", "Adjacent \nLine-2 TIN", "Adjacent \nLine-3 TIN", "Adjacent \nLine-4 TIN", "Adjacent \nLine-5 TIN", "Tag \nDuplication", null, "Page#X", "Page#Y", "CRC"], "widths": [10.43, 7.29, 6.14, 19.71, 7.57, 9.43, 9.29, 13.0, 13.0, 13.0, 13.0, 10.0, 7.71, 18.43, 18.29, 9.57], "row2": 45.0, "freeze": null}, "JN_TAGINFO": {"groups": [["A1:I1", "Adjustment/Junction"], ["J1:L1", "Nominal Dir"], ["M1:O1", "Reverse"], ["Q1:S1", "Generated Data"]], "headers": ["Type of Tag", "Version", "TCAS UID", "0-Main tag\n1-Dup tag", "Abs location \nmeters1", "ABS \nReset-1", "Abs location meters2", "ABS Reset-2", "Location_correction_type", "com required   0-required            1-not required", "Tin1", "SECTION         0-station\n1-absolute\n2-autoblock\n3-virtual block", "com required   0-required            1-not required", "Tin2", "SECTION                       0-station\n1-absolute\n2-autoblock\n3-virtual block", null, "Page#X", "Page#Y", "CRC"], "widths": [8.29, 10.86, 9.29, 12.29, 15.86, 8.29, 13.71, 9.86, 13.71, 14.57, 9.71, 17.0, 15.86, 11.43, 16.86, 17.29, 18.71, 13.0, 9.71], "row2": 78.75, "freeze": null}, "LG_TAGINFO": {"groups": [["A1:M1", "Gate Tags"], ["O1:Q1", "Nominal Dir"], ["R1:T1", "Reverse"], ["V1:X1", "Generated Data"]], "headers": ["Type of Tag", "Version", "Tag ID", "Abs location \nIn meters", "Tag \nPlacement", "lc gate approch tag in direction of applicability", "Applicable Direction 0-nominal 1-reverse", "GateIdNumber", "GateId\nAlpha", "Gate\nType\n0-Man\n1-UML\n", "DistIn\nMeters", "Auto\nWisil\n0-NO\n1-YES", "Type of\nAuto\nWisil", "Tag type", "com required   0-required            1-not required", "Tin \nin Nominal", "Section in Nominal", "com required   0-required            1-not required", "Tin in Reverse", "Section in Reverse", null, "Page#X", "Page#Y", "CRC"], "widths": [13.0, 13.0, 13.0, 13.0, 13.0, 13.43, 13.86, 13.0, 13.0, 13.0, 13.0, 13.0, 13.0, 13.0, 13.86, 13.0, 13.0, 14.43, 13.0, 13.0, 13.0, 13.0, 13.0, 13.0], "row2": 89.25, "freeze": null}};
  // the KAVACH field shown in each column of a sheet (null: the empty column before the generated data)
  const COLS = {
    GEN_TAGINFO: ['type', 'version', 'uid', 'abs_loc', 'placement', 'dup', 'comm_nom', 'tin_nom', 'stn_nom', 'sec_nom', 'comm_rev', 'tin_rev', 'stn_rev', 'sec_rev', null, 'page_x', 'page_y', 'crc'],
    AL_TAGINFO: ['type', 'version', 'uid', 'abs_loc', 'tin_nom', 'tin_rev', 'adj1', 'adj2', 'adj3', 'adj4', 'adj5', 'dup', null, 'page_x', 'page_y', 'crc'],
    JN_TAGINFO: ['type', 'version', 'uid', 'dup', 'abs_loc', 'reset1', 'abs_loc2', 'reset2', 'corr_type', 'comm_nom', 'tin_nom', 'sec_nom', 'comm_rev', 'tin_rev', 'sec_rev', null, 'page_x', 'page_y', 'crc'],
    LG_TAGINFO: ['type', 'version', 'uid', 'abs_loc', 'placement', 'lc_approach', 'lc_dir', 'gate_id', 'gate_alpha', 'gate_type', 'gate_dist', 'whistle', 'whistle_type', 'dup', 'comm_nom', 'tin_nom', 'sec_nom', 'comm_rev', 'tin_rev', 'sec_rev', null, 'page_x', 'page_y', 'crc'],
  };
  const SHEET_OF_TYPE = { 9: 'GEN_TAGINFO', 11: 'AL_TAGINFO', 12: 'JN_TAGINFO', 10: 'LG_TAGINFO' };
  // a duplicate row shows its location as a formula on the main row, as the TD workbooks do (=D3+4, =D3-4, =E3)
  const LINKED = { GEN_TAGINFO: ['abs_loc'], AL_TAGINFO: ['abs_loc'], LG_TAGINFO: ['abs_loc'], JN_TAGINFO: ['abs_loc', 'abs_loc2'] };

  const xml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const col = n => { let s = ''; for (n++; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
  const str = (ref, v, st) => `<c r="${ref}" s="${st}" t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`;
  const num = (ref, v, st) => `<c r="${ref}" s="${st}"><v>${v}</v></c>`;
  const fx = (ref, f, v, st) => `<c r="${ref}" s="${st}"><f>${xml(f)}</f><v>${v}</v></c>`;
  // styles: 1 group title, 2 column title, 3 column title (generated data, green), 4 value, 5 generated value,
  // 6 Header label, 7 Header value, 8 note
  const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="5"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="12"/><name val="Calibri"/><family val="2"/></font><font><sz val="10"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><i/><sz val="10"/><color rgb="FF595959"/><name val="Calibri"/><family val="2"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF92D050"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDDEBF7"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="9">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center"/></xf>
<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="left"/></xf>
<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

  function sheetXml(rows, opt) {
    const cols = (opt.widths || []).map((w, i) => w ? `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>` : '').join('');
    const pane = opt.freeze ? (() => { const m = /^([A-Z]+)(\d+)$/.exec(opt.freeze), x = m[1].charCodeAt(0) - 65, y = +m[2] - 1;
      return `<pane xSplit="${x}" ySplit="${y}" topLeftCell="${opt.freeze}" activePane="bottomRight" state="frozen"/><selection pane="bottomRight" activeCell="${opt.freeze}" sqref="${opt.freeze}"/>`; })() : '';
    const body = rows.map((r, i) => `<row r="${i + 1}"${r.ht ? ` ht="${r.ht}" customHeight="1"` : ''}>${r.cells.join('')}</row>`).join('');
    const merges = (opt.merges || []).length ? `<mergeCells count="${opt.merges.length}">${opt.merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '';
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetViews><sheetView workbookViewId="0"${opt.first ? ' tabSelected="1"' : ''}>${pane}</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>${cols ? `<cols>${cols}</cols>` : ''}<sheetData>${body}</sheetData>${merges}<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;
  }

  function tagSheet(name, rows) {
    const L = LAYOUT[name], C = COLS[name], out = [];
    const g = [], titleCols = new Set();
    for (const [range, title] of L.groups) { const a = range.split(':')[0]; g.push(str(a, title, 1)); titleCols.add(a.replace(/\d+/, '')); }
    // empty cells inside a merged title still get the title style, so its border is drawn
    for (const [range] of L.groups) { const [a, b] = range.split(':'); for (let c = a.charCodeAt(0) + 1; c <= b.charCodeAt(0); c++) g.push(`<c r="${String.fromCharCode(c)}1" s="1"/>`); }
    g.sort((p, q) => p.match(/r="([A-Z]+)/)[1].localeCompare(q.match(/r="([A-Z]+)/)[1]) || 0);
    out.push({ cells: g });
    out.push({ ht: L.row2, cells: L.headers.map((h, i) => h === null ? '' : str(col(i) + 2, h, C[i] === 'page_x' || C[i] === 'page_y' || C[i] === 'crc' ? 3 : 2)) });
    let mainRow = 0;
    for (const t of rows) {
      const r = out.length + 1, f = t.fields, cells = [];
      if (t.kind === 'main') mainRow = r;
      C.forEach((k, i) => {
        if (k === null) return;
        const ref = col(i) + r;
        if (k === 'page_x' || k === 'page_y') return cells.push(str(ref, t[k], 5));
        if (k === 'crc') return cells.push(str(ref, parseInt(t.crc, 16).toString(16), 5));
        const v = f[k] ?? 0;
        if (t.kind === 'duplicate' && mainRow && LINKED[name].includes(k)) {
          const main = col(i) + mainRow, base = t.main ? t.main.fields[k] : null, d = base === null || base === undefined ? 0 : v - base;
          return cells.push(fx(ref, d ? `${main}${d > 0 ? '+' : ''}${d}` : main, v, 4));
        }
        cells.push(num(ref, v, 4));
      });
      out.push({ cells });
    }
    return sheetXml(out, { widths: L.widths, merges: L.groups.map(q => q[0]), freeze: L.freeze || 'D3' });
  }

  function headerSheet(meta, counts) {
    const rows = [], put = (r, cells) => { rows[r - 1] = { cells }; };
    put(1, [str('A1', 'Station Name:', 6), str('C1', meta.stationName || '', 7), str('G1', 'Division:', 6), str('I1', meta.division || '', 7), str('L1', 'CODE:', 6), str('M1', meta.code || '', 7)]);
    put(2, [str('A2', 'Station ID:', 6), meta.stationId ? num('C2', meta.stationId, 7) : str('C2', '', 7), str('G2', 'Section:', 6), str('I2', meta.section || '', 7)]);
    put(4, [str('A4', 'RFID LAYOUT DRAWING NO. ', 6), str('C4', meta.drawing || '', 7), str('E4', 'Rev:', 6), str('F4', meta.rev || '', 7)]);
    put(6, [str('A6', `Generated by Pump Data from ${meta.file || 'the layout'} on ${meta.date} with the KAVACH tag data rules. Check every value against the drawing before programming.`, 8)]);
    put(8, [str('A8', 'Station IDs used:', 6), str('C8', Object.entries(meta.stationIds || {}).map(([n, v]) => n + ' ' + v).join(' · '), 7)]);
    put(9, [str('A9', 'Tags:', 6), str('C9', Object.entries(counts).map(([n, v]) => `${n} ${v}`).join(' · ') + ' (main tags; each has a duplicate row)', 7)]);
    if (meta.left && meta.left.length) put(10, [str('A10', 'Not saved:', 6), str('C10', `${meta.left.length} tags beyond the station borders: ${meta.left.map(u => 'R-' + u).join(', ')} (add one with the correction "<tag> include 1")`, 7)]);
    const warn = meta.warnings || [];
    put(11, [str('A11', warn.length ? 'Check on the drawing:' : 'Check on the drawing: nothing to check', 6)]);
    warn.forEach((w, i) => put(12 + i, [str('A' + (12 + i), (w.uid ? 'R-' + w.uid + ': ' : '') + w.message, 7)]));
    for (let i = 0; i < rows.length; i++) if (!rows[i]) rows[i] = { cells: [] };
    return sheetXml(rows, { widths: [28, 24.3, 29, 18, 12, 14, 14, 10, 24, 10, 10, 10, 18], merges: ['A1:B1', 'C1:F1', 'G1:H1', 'I1:K1', 'A2:B2', 'C2:F2', 'G2:H2', 'I2:K2', 'A4:B4', 'C4:D4'], first: true });
  }

  function build(result, meta) {
    const groups = { GEN_TAGINFO: [], AL_TAGINFO: [], JN_TAGINFO: [], LG_TAGINFO: [] }, mains = new Map();
    for (const t of result.tags) if (t.kind === 'main') mains.set(t.uid, t);
    for (const t of result.tags) { const s = SHEET_OF_TYPE[t.fields.type]; if (s) groups[s].push({ ...t, main: t.kind === 'duplicate' ? mains.get(t.uid) : null }); }
    const counts = Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.filter(t => t.kind === 'main').length]));
    const names = ['Header', 'GEN_TAGINFO', 'AL_TAGINFO', 'JN_TAGINFO', 'LG_TAGINFO'];
    const sheets = [headerSheet(meta, counts), ...names.slice(1).map(n => tagSheet(n, groups[n]))];
    const files = [
      { name: '[Content_Types].xml', text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>` },
      { name: '_rels/.rels', text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/></Relationships>` },
      { name: 'docProps/core.xml', text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml('TD workbook ' + (meta.stationName || ''))}</dc:title><dc:creator>Pump Data</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</dcterms:created></cp:coreProperties>` },
      { name: 'docProps/app.xml', text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Pump Data</Application></Properties>` },
      { name: 'xl/workbook.xml', text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>` },
      { name: 'xl/_rels/workbook.xml.rels', text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
      { name: 'xl/styles.xml', text: STYLES },
      ...sheets.map((text, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, text })),
    ];
    return { blob: window.RouteDeskDxf.zipFiles(files, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), counts };
  }

  window.PumpedTD = { build };
})();
