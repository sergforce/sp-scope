const $ = (selector) => document.querySelector(selector);
const palette = ['#6fe1b7','#6bb7ff','#ffbd69','#ff7a90','#b494ff','#62d7e6','#e4e878','#ff9f68','#8ddc66','#f07ce8','#4fd1c5','#f6c85f','#9ab8ff','#ff6b6b','#c6e58d','#d4995b','#5ee2a0','#8fa8ff','#ff8ac7','#75d5fd','#c8a6ff','#ffc857','#a0e426','#e0aaff'];
const state = { files: [], view: 'cartesian', zoom: 1, pan: 0, smithZoom: 1, smithPanX: 0, smithPanY: 0, drag: false, dragMoved: false, dragStartX: 0, dragStartY: 0, lastX: 0, lastY: 0, hoverX: null, hoverY: null, smithHover: null, markersEnabled: false, markers: [], markerCounter: 0, pendingMarkerTimer: null };
const canvas = $('#chart');
const ctx = canvas.getContext('2d');

function toast(message) {
  const element = $('#toast');
  element.textContent = message;
  element.classList.add('show');
  clearTimeout(element._id);
  element._id = setTimeout(() => element.classList.remove('show'), 2600);
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
}

function splitLine(line) {
  if (line.includes(',')) return [',', line.split(',')];
  if (line.includes(';')) return [';', line.split(';')];
  if (line.includes('\t')) return ['Tab', line.split('\t')];
  return ['Space', line.trim().split(/\s+/)];
}

function colorFor(seriesIndex) {
  return palette[(seriesIndex + state.files.length * 3) % palette.length];
}

function parseTouchstone(text, name) {
  const match = name.match(/\.s(\d+)p$/i);
  if (!match) return null;
  const ports = Number(match[1]);
  if (!ports || ports > 99) throw Error('The Touchstone port count is not supported.');
  const option = (text.match(/^\s*#\s*([^\r\n]+)/m) || [])[1] || 'GHz S MA R 50';
  const parts = option.trim().split(/\s+/);
  const sourceUnit = (parts[0] || 'GHz').toUpperCase();
  const format = (parts[2] || 'MA').toUpperCase();
  const numbers = [];
  text.split(/\r?\n/).forEach(line => {
    const clean = line.split('!')[0].trim();
    if (!clean || clean.startsWith('#') || clean.startsWith('[')) return;
    clean.split(/\s+/).forEach(value => {
      const number = Number(value);
      if (Number.isFinite(number)) numbers.push(number);
    });
  });
  const stride = 1 + 2 * ports * ports;
  if (numbers.length < stride) throw Error(`This ${ports}-port Touchstone file has no complete frequency records.`);
  const records = [];
  for (let i = 0; i + stride <= numbers.length; i += stride) records.push(numbers.slice(i, i + stride));
  const frequencyFactor = ({HZ:1e-9, KHZ:1e-6, MHZ:1e-3, GHZ:1}[sourceUnit] || 1);
  const series = [], smith = [];
  for (let p = 0; p < ports * ports; p++) {
    const to = p % ports + 1;
    const from = Math.floor(p / ports) + 1;
    const parameter = ports > 9 ? `S(${to},${from})` : `S${to}${from}`;
    const values = records.map(row => {
      const a = row[1 + p * 2], b = row[2 + p * 2];
      if (format === 'RI') return {re: a, im: b};
      const magnitude = format === 'DB' ? 10 ** (a / 20) : a, radians = b * Math.PI / 180;
      return {re: magnitude * Math.cos(radians), im: magnitude * Math.sin(radians)};
    });
    const seriesIndices = [];
    const linearValues = values.map(value => Math.hypot(value.re, value.im));
    const dbValues = linearValues.map(value => 20 * Math.log10(Math.max(value, 1e-15)));
    const phaseValues = format === 'RI' ? values.map(value => Math.atan2(value.im, value.re) * 180 / Math.PI) : records.map(row => row[2 + p * 2]);
    const magnitudeDisplay = format === 'DB' ? 'db' : 'linear';
    seriesIndices.push(series.length);
    series.push({parameter,kind:'magnitude',linearValues,dbValues,name:`${parameter} magnitude${magnitudeDisplay==='db'?' (dB)':''}`,unit:magnitudeDisplay==='db'?'dB':'',values:magnitudeDisplay==='db'?dbValues:linearValues,color:colorFor(series.length),visible:false});
    seriesIndices.push(series.length);
    series.push({name:`${parameter} phase (°)`,unit:'°',values:phaseValues,color:colorFor(series.length),visible:false});
    smith.push({name: parameter, values, seriesIndices, color: series[seriesIndices[0]].color});
  }
  const defaultSeries = series.find(item => item.kind === 'magnitude' && /^(?:S21|S\(2,1\))$/i.test(item.parameter)) || series.find(item => item.kind === 'magnitude') || series[0];
  if (defaultSeries) defaultSeries.visible = true;
  return { name, x: records.map(row => row[0] * frequencyFactor), xUnit: 'GHz', series, smith, magnitudeDisplay: format === 'DB' ? 'db' : 'linear', detail: `Touchstone · ${format} · ${sourceUnit}` };
}

function parseData(text, name) {
  const touchstone = parseTouchstone(text, name);
  if (touchstone) return touchstone;
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map(line => line.trim()).filter(line => line && !/^(#|\/\/)/.test(line));
  if (lines.length < 2) throw Error('The file does not contain enough rows.');
  const [delimiter, first] = splitLine(lines[0]);
  const numeric = first.every(value => Number.isFinite(Number(value)));
  const headers = numeric ? first.map((_, i) => i === 0 ? 'X' : `Characteristic ${i}`) : first.map((value, i) => value.trim() || `Column ${i + 1}`);
  const raw = (numeric ? lines : lines.slice(1)).map(line => splitLine(line)[1].map(value => Number(value.trim()))).filter(row => row.length >= 2 && row.some(Number.isFinite));
  if (!raw.length) throw Error('No numeric characteristic data was found.');
  const width = Math.max(...raw.map(row => row.length));
  const columns = Array.from({length: width}, (_, i) => raw.map(row => row[i]));
  let x = columns[0];
  let start = 1;
  if (!x.every(Number.isFinite)) { x = raw.map((_, i) => i); start = 0; }
  const series = [];
  for (let i = start; i < width; i++) {
    const values = columns[i];
    if (values.filter(Number.isFinite).length > 1) series.push({ name: headers[i] || `Characteristic ${i + 1}`, unit: '', values, color: colorFor(series.length), visible: series.length === 0 });
  }
  if (!series.length) throw Error('No plottable characteristic columns were found.');
  return { name, x, xUnit: '', series, smith: [], detail: delimiter };
}

function addData(data) {
  data.id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  state.files.forEach(file => { file.open = false; });
  data.open = true;
  state.files.push(data);
  $('#dropzone').classList.add('hidden');
  fit();
  renderUI();
  toast(`${data.name} added to workspace`);
}

function isSPFileName(name) {
  return /\.(?:sp|s\d+p)$/i.test(name);
}

function readZipDirectory(buffer) {
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  if (bytes.length < 22) throw Error('This does not appear to be a valid ZIP archive.');
  const minimum = Math.max(0, bytes.length - 22 - 0xffff);
  let end = -1;
  for (let offset = bytes.length - 22; offset >= minimum; offset--) {
    if (view.getUint32(offset, true) === 0x06054b50) { end = offset; break; }
  }
  if (end < 0) throw Error('This does not appear to be a valid ZIP archive.');
  const count = view.getUint16(end + 10, true), directoryOffset = view.getUint32(end + 16, true);
  if (count === 0xffff || directoryOffset === 0xffffffff) throw Error('ZIP64 archives are not supported yet.');
  const entries = [];
  let offset = directoryOffset;
  for (let index = 0; index < count; index++) {
    if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) throw Error('The ZIP directory is damaged.');
    const flags = view.getUint16(offset + 8, true), method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true), nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true), commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true), next = offset + 46 + nameLength + extraLength + commentLength;
    if (next > bytes.length) throw Error('The ZIP directory is damaged.');
    const name = new TextDecoder('utf-8').decode(bytes.subarray(offset + 46, offset + 46 + nameLength)).replace(/\\/g, '/').replace(/^\.\//, '');
    if (!name.endsWith('/') && isSPFileName(name)) entries.push({name, flags, method, compressedSize, localOffset});
    offset = next;
  }
  return entries;
}

async function readZipEntry(buffer, entry) {
  if (entry.flags & 1) throw Error('Encrypted ZIP entries are not supported.');
  const bytes = new Uint8Array(buffer), view = new DataView(buffer), offset = entry.localOffset;
  if (offset + 30 > bytes.length || view.getUint32(offset, true) !== 0x04034b50) throw Error('An archived file header is damaged.');
  const nameLength = view.getUint16(offset + 26, true), extraLength = view.getUint16(offset + 28, true);
  const start = offset + 30 + nameLength + extraLength, end = start + entry.compressedSize;
  if (end > bytes.length) throw Error('An archived file is incomplete.');
  const compressed = bytes.slice(start, end);
  if (entry.method === 0) return new TextDecoder().decode(compressed);
  if (entry.method !== 8) throw Error(`ZIP compression method ${entry.method} is not supported.`);
  if (!('DecompressionStream' in window)) throw Error('ZIP decompression is not supported by this browser.');
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new TextDecoder().decode(await new Response(stream).arrayBuffer());
}

function addDataBatch(dataSets, archiveName, failed) {
  if (!dataSets.length) {
    toast(failed ? `No readable SP files found in ${archiveName}` : `No SP files found in ${archiveName}`);
    return;
  }
  state.files.forEach(file => { file.open = false; });
  const firstFileIndex = state.files.length;
  dataSets.forEach((data, dataIndex) => {
    data.id = `${Date.now()}-${dataIndex}-${Math.random().toString(36).slice(2)}`;
    data.open = dataIndex === dataSets.length - 1;
    data.series.forEach((series, seriesIndex) => { series.color = palette[(seriesIndex + (firstFileIndex + dataIndex) * 3) % palette.length]; });
    (data.smith || []).forEach(item => { item.color = data.series[item.seriesIndices[0]].color; });
    state.files.push(data);
  });
  $('#dropzone').classList.add('hidden');
  fit();
  const suffix = failed ? ` · ${failed} skipped` : '';
  toast(`${dataSets.length} SP file${dataSets.length === 1 ? '' : 's'} loaded from ${archiveName}${suffix}`);
}

async function loadZip(file) {
  try {
    const buffer = await file.arrayBuffer(), entries = readZipDirectory(buffer);
    if (!entries.length) { toast(`No SP files found in ${file.name}`); return; }
    const dataSets = [];
    let failed = 0;
    for (const entry of entries) {
      try { dataSets.push(parseData(await readZipEntry(buffer, entry), entry.name)); }
      catch (error) { failed++; console.warn(`${entry.name}: ${error.message}`); }
    }
    addDataBatch(dataSets, file.name, failed);
  } catch (error) {
    toast(`${file.name}: ${error.message}`);
  }
}

async function loadFile(file) {
  if (!file) return;
  if (/\.zip$/i.test(file.name)) { await loadZip(file); return; }
  try { addData(parseData(await file.text(), file.name)); }
  catch (error) { toast(`${file.name}: ${error.message}`); }
}

async function loadFiles(files) {
  for (const file of Array.from(files || [])) await loadFile(file);
}

function sample() {
  const rows = ['Time,Temperature,Pressure,Flow rate'];
  for (let i = 0; i < 240; i++) {
    const t = i * .25;
    rows.push([t.toFixed(2),(58+8*Math.sin(i/18)+1.5*Math.sin(i/4)).toFixed(3),(102+4*Math.cos(i/27)+i*.012).toFixed(3),(32+11*Math.sin(i/33)*Math.cos(i/9)).toFixed(3)].join(','));
  }
  addData(parseData(rows.join('\n'), `sample-${state.files.length + 1}.sp`));
}

function allSeries() { return state.files.flatMap(file => file.series); }
function visibleEntries() { return state.files.flatMap(file => file.series.filter(series => series.visible).map(series => ({file, series}))); }
function smithEntries() { return state.files.flatMap(file => (file.smith || []).filter(item => item.seriesIndices.some(index => file.series[index].visible)).map(item => ({file,item,color:item.color || file.series[item.seriesIndices[0]].color}))); }

function globalRange() {
  const values = state.files.flatMap(file => file.x.filter(Number.isFinite));
  if (!values.length) return {min: 0, max: 1};
  const min = Math.min(...values), max = Math.max(...values);
  return {min, max: max === min ? min + 1 : max};
}

function viewRange() {
  const full = globalRange();
  const total = full.max - full.min;
  const span = total / state.zoom;
  const offset = state.zoom === 1 ? 0 : (state.pan / (state.zoom - 1)) * (total - span);
  return {min: full.min + offset, max: full.min + offset + span};
}

function removeFile(id) {
  const file = state.files.find(item => item.id === id);
  state.files = state.files.filter(item => item.id !== id);
  if (!state.files.length) {
    state.markers = [];
    $('#dropzone').classList.remove('hidden');
  }
  fit();
  renderUI();
  toast(file ? `${file.name} unloaded` : 'File unloaded');
}

function clearWorkspace() {
  state.files = [];
  state.markers = [];
  state.hoverX = null;
  $('#chartTooltip').classList.remove('show');
  $('#dropzone').classList.remove('hidden');
  fit();
  renderUI();
  toast('Workspace cleared');
}

function setMagnitudeDisplay(file, mode) {
  if (!['linear','db'].includes(mode)) return;
  file.magnitudeDisplay = mode;
  file.series.filter(series => series.kind === 'magnitude').forEach(series => {
    series.values = mode === 'db' ? series.dbValues : series.linearValues;
    series.name = `${series.parameter} magnitude${mode === 'db' ? ' (dB)' : ''}`;
    series.unit = mode === 'db' ? 'dB' : '';
  });
  renderUI();
  draw();
  toast(`${file.name}: magnitude shown in ${mode === 'db' ? 'dB' : 'linear units'}`);
}

function markerFrequencyUnit() {
  const units = [...new Set(state.files.map(file => file.xUnit).filter(Boolean))];
  return units.length === 1 ? units[0] : '';
}

function markerColumns() {
  if (state.view === 'smith') {
    return smithEntries().map(entry => ({
      ...entry,
      type: 'smith',
      name: `${entry.file.name}/${entry.item.name}`,
      unit: 'dB / °'
    }));
  }
  return visibleEntries().map(entry => ({
    ...entry,
    type: 'cartesian',
    color: entry.series.color,
    name: `${entry.file.name}/${entry.series.name}`,
    unit: entry.series.unit
  }));
}

function markerValue(column, frequency) {
  const index = nearestIndex(column.file.x, frequency);
  if (index < 0) return {html: '—', sampledAt: NaN};
  if (column.type === 'smith') {
    const value = column.item.values[index];
    if (!value || !Number.isFinite(value.re) || !Number.isFinite(value.im)) return {html: '—', sampledAt: column.file.x[index]};
    const magnitude = Math.hypot(value.re, value.im);
    const db = 20 * Math.log10(Math.max(magnitude, 1e-15));
    const angle = Math.atan2(value.im, value.re) * 180 / Math.PI;
    return {html: `${fmt(db)} dB / ${fmt(angle)}°`, sampledAt: column.file.x[index]};
  }
  const value = column.series.values[index];
  return {html: Number.isFinite(value) ? `${fmt(value)}${column.unit ? ` ${escapeHTML(column.unit)}` : ''}` : '—', sampledAt: column.file.x[index]};
}

function renderMarkerTable() {
  const panel = $('#markersPanel'), tableHost = $('#markerTable'), toggle = $('#markersBtn');
  panel.hidden = !state.markersEnabled;
  $('.main').classList.toggle('markers-open', state.markersEnabled);
  toggle.classList.toggle('active', state.markersEnabled);
  toggle.setAttribute('aria-pressed', String(state.markersEnabled));
  $('#markerCount').textContent = state.markers.length;
  $('#clearMarkers').disabled = !state.markers.length;
  if (!state.markers.length) {
    const hasVisible = markerColumns().length > 0;
    tableHost.innerHTML = `<div class="marker-empty"><div><strong>No markers yet</strong>${hasVisible ? 'Click the plot to capture the nearest measured frequency.' : 'Make at least one trace visible, then click the plot.'}</div></div>`;
    return;
  }
  const columns = markerColumns(), frequencyUnit = markerFrequencyUnit();
  const head = columns.map(column => `<th><span class="marker-column" title="${escapeHTML(column.name)}"><span class="swatch" style="background:${column.color}"></span><span>${escapeHTML(column.name)}${column.unit ? ` · ${escapeHTML(column.unit)}` : ''}</span></span></th>`).join('');
  const rows = state.markers.map((marker, index) => {
    const values = columns.map(column => {
      const result = markerValue(column, marker.frequency);
      return `<td class="marker-value" title="Nearest sample: ${escapeHTML(fmtFrequency(result.sampledAt, column.file.xUnit))}">${result.html}</td>`;
    }).join('');
    const frequency = fmtFrequency(marker.frequency, frequencyUnit);
    return `<tr><td>M${index + 1}</td><td>${escapeHTML(frequency)}</td>${values}<td><button class="marker-delete" data-marker-id="${marker.id}" aria-label="Delete marker at ${escapeHTML(frequency)}" title="Delete marker">×</button></td></tr>`;
  }).join('');
  tableHost.innerHTML = `<table class="marker-table"><thead><tr><th>Marker</th><th>Frequency</th>${head}<th>Action</th></tr></thead><tbody>${rows}</tbody></table>`;
  tableHost.querySelectorAll('.marker-delete').forEach(button => {
    button.onclick = () => {
      state.markers = state.markers.filter(marker => marker.id !== Number(button.dataset.markerId));
      renderMarkerTable();
      draw();
    };
  });
}

function addMarker(frequency) {
  if (!Number.isFinite(frequency)) return;
  const range = globalRange(), tolerance = Math.max(1e-12, Math.abs(range.max - range.min) * 1e-9);
  if (state.markers.some(marker => Math.abs(marker.frequency - frequency) <= tolerance)) {
    toast(`A marker already exists at ${fmtFrequency(frequency, markerFrequencyUnit())}`);
    return;
  }
  state.markers.push({id: ++state.markerCounter, frequency});
  state.markers.sort((a, b) => a.frequency - b.frequency);
  renderMarkerTable();
  draw();
  toast(`Marker added at ${fmtFrequency(frequency, markerFrequencyUnit())}`);
}

function findNearestSmithPoint(clientX, clientY) {
  const entries = smithEntries(), rect = canvas.getBoundingClientRect(), {toPoint} = smithGeometry(rect);
  const mouseX = clientX - rect.left, mouseY = clientY - rect.top;
  let nearest = null, best = Infinity;
  entries.forEach(entry => entry.item.values.forEach((value, index) => {
    const point = toPoint(value.re, value.im), distance = (point.x - mouseX) ** 2 + (point.y - mouseY) ** 2;
    if (distance < best) { best = distance; nearest = {...entry, index}; }
  }));
  return nearest;
}

function addMarkerFromPoint(clientX, clientY, view) {
  if (!state.markersEnabled || view !== state.view) return;
  if (view === 'smith') {
    const nearest = findNearestSmithPoint(clientX, clientY);
    if (!nearest) { toast('Make at least one Smith trace visible first'); return; }
    addMarker(nearest.file.x[nearest.index]);
    return;
  }
  const entries = visibleEntries();
  if (!entries.length) { toast('Make at least one trace visible first'); return; }
  const rect = canvas.getBoundingClientRect(), pad = {l:76,r:22,t:25,b:58};
  const x = clientX - rect.left, y = clientY - rect.top;
  if (x < pad.l || x > rect.width - pad.r || y < pad.t || y > rect.height - pad.b) return;
  const xView = viewRange(), target = xView.min + (x - pad.l) / Math.max(1, rect.width - pad.l - pad.r) * (xView.max - xView.min);
  const files = [...new Set(entries.map(entry => entry.file))];
  let frequency = NaN, distance = Infinity;
  files.forEach(file => {
    const index = nearestIndex(file.x, target), candidate = file.x[index], delta = Math.abs(candidate - target);
    if (Number.isFinite(candidate) && delta < distance) { frequency = candidate; distance = delta; }
  });
  addMarker(frequency);
}

function renderUI() {
  const query = $('#search').value.trim().toLowerCase();
  const list = $('#charList');
  list.innerHTML = '';
  state.files.forEach(file => {
    const fileMatches = file.name.toLowerCase().includes(query);
    const source = state.view === 'smith' ? (file.smith || []) : file.series;
    const matching = source.filter(item => !query || fileMatches || item.name.toLowerCase().includes(query));
    if (!matching.length) return;
    const group = document.createElement('div');
    group.className = `file-group ${file.open || query ? 'open' : ''}`;
    const visibleCount = state.view === 'smith' ? (file.smith || []).filter(item => item.seriesIndices.some(index => file.series[index].visible)).length : file.series.filter(series => series.visible).length;
    const dbSwitch = file.magnitudeDisplay ? `<label class="db-switch" title="Display magnitude in dB"><span>dB</span><input type="checkbox" ${file.magnitudeDisplay==='db'?'checked':''} aria-label="Display ${escapeHTML(file.name)} magnitude in dB"></label>` : '<span class="db-switch-spacer"></span>';
    group.innerHTML = `<div class="file-head"><button class="file-toggle" aria-expanded="${file.open || !!query}" title="${escapeHTML(file.name)}"><span class="chevron">›</span><span class="file-name">${escapeHTML(file.name)}</span></button>${dbSwitch}<span class="file-count">${visibleCount}/${source.length}</span><button class="remove-file" aria-label="Unload ${escapeHTML(file.name)}" title="Unload file">×</button></div><div class="parameter-list"></div>`;
    group.querySelector('.file-toggle').onclick = () => { file.open = !file.open; renderUI(); };
    group.querySelector('.remove-file').onclick = () => removeFile(file.id);
    const unitSwitch = group.querySelector('.db-switch input');
    if (unitSwitch) unitSwitch.onchange = event => setMagnitudeDisplay(file, event.target.checked ? 'db' : 'linear');
    const parameters = group.querySelector('.parameter-list');
    matching.forEach(item => {
      const isSmith = state.view === 'smith';
      const checked = isSmith ? item.seriesIndices.some(index => file.series[index].visible) : item.visible;
      const color = isSmith ? item.color || file.series[item.seriesIndices[0]].color : item.color;
      const finite = isSmith ? [] : item.values.filter(Number.isFinite);
      const max = finite.length ? Math.max(...finite) : NaN;
      const row = document.createElement('label');
      row.className = 'char-row';
      row.innerHTML = `<input type="checkbox" ${checked ? 'checked' : ''} aria-label="Show ${escapeHTML(file.name)}/${escapeHTML(item.name)}"><input type="color" class="color-picker" value="${color}" aria-label="Change color for ${escapeHTML(file.name)}/${escapeHTML(item.name)}" title="Change trace color"><span class="char-name" title="${escapeHTML(item.name)}">${escapeHTML(item.name)}</span><span class="char-max">${isSmith ? '' : Number.isFinite(max) ? fmt(max) : '—'}</span>`;
      row.querySelector('input').onchange = event => { if(isSmith){item.seriesIndices.forEach((index,position)=>{file.series[index].visible=event.target.checked&&position===0});}else item.visible=event.target.checked;renderUI();draw(); };
      const picker = row.querySelector('.color-picker');
      picker.onclick = event => event.stopPropagation();
      picker.oninput = event => { item.color = event.target.value; renderMarkerTable(); draw(); };
      parameters.append(row);
    });
    list.append(group);
  });
  if (!list.children.length) list.innerHTML = `<div class="empty-list">${state.files.length ? 'No matching files or parameters.' : 'Add files to build a comparison workspace.'}</div>`;
  const series = allSeries(), selectable = state.view === 'smith' ? state.files.flatMap(file=>file.smith||[]) : series, visible = state.view === 'smith' ? smithEntries().length : series.filter(item => item.visible).length, range = globalRange();
  $('#fileMeta').textContent = state.files.length ? `${state.files.length} file${state.files.length === 1 ? '' : 's'} · ${selectable.length} parameters` : 'Workspace empty';
  $('#samples').textContent = state.files.length || '—';
  $('#visible').textContent = selectable.length ? `${visible}/${selectable.length}` : '—';
  $('#xRange').textContent = state.files.length ? `${fmt(range.min)}–${fmt(range.max)}` : '—';
  $('#format').textContent = state.files.length ? state.files.reduce((sum, file) => sum + file.x.length, 0).toLocaleString() : '—';
  $('#toggleAll').textContent = visible ? 'Hide all' : 'Show all';
  $('#clearBtn').disabled = !state.files.length;
  $('#zoomText').textContent = `${Math.round((state.view === 'smith' ? state.smithZoom : state.zoom) * 100)}%`;
  $('#cartesianBtn').classList.toggle('active',state.view==='cartesian');
  $('#smithBtn').classList.toggle('active',state.view==='smith');
  ['zoomOut','zoomIn','fitBtn','resetBtn'].forEach(id=>{$('#'+id).disabled=false});
  const baseHint = state.view === 'smith' ? 'Scroll to zoom · drag to pan · double-click to fit · hover for values' : 'Scroll to zoom · drag to pan · double-click to fit';
  $('#viewHint').textContent = state.markersEnabled ? `Click plot to add marker · ${baseHint}` : baseHint;
  renderMarkerTable();
}

function fmt(number) {
  if (!Number.isFinite(number)) return '—';
  const absolute = Math.abs(number);
  return absolute >= 10000 || (absolute > 0 && absolute < .01) ? number.toExponential(2) : Number(number.toFixed(4)).toLocaleString();
}

function fmtFrequency(value, unit = '') {
  if (!Number.isFinite(value)) return '—';
  if (unit.toUpperCase() !== 'GHZ') return `${fmt(value)}${unit ? ` ${unit}` : ''}`;
  const hz = value * 1e9, absolute = Math.abs(hz);
  const [scale, label] = absolute >= 1e9 ? [1e9, 'GHz'] : absolute >= 1e6 ? [1e6, 'MHz'] : absolute >= 1e3 ? [1e3, 'kHz'] : [1, 'Hz'];
  return `${fmt(hz / scale)} ${label}`;
}

function niceStep(span, target = 6) {
  if (!Number.isFinite(span) || span <= 0) return 1;
  const rough = span / Math.max(1, target), power = 10 ** Math.floor(Math.log10(rough)), fraction = rough / power;
  const nice = fraction < Math.sqrt(2) ? 1 : fraction < Math.sqrt(5) ? 2 : fraction < Math.sqrt(12.5) ? 2.5 : fraction < Math.sqrt(50) ? 5 : 10;
  return nice * power;
}

function niceTicks(min, max, target = 6, extend = false) {
  const step = niceStep(max - min, target), low = extend ? Math.floor(min / step) * step : min, high = extend ? Math.ceil(max / step) * step : max;
  const first = Math.ceil((low - step * 1e-9) / step) * step, last = Math.floor((high + step * 1e-9) / step) * step, ticks = [];
  for (let value = first, i = 0; value <= last + step * 1e-9 && i < 100; value += step, i++) ticks.push(Math.abs(value) < step * 1e-10 ? 0 : Number(value.toPrecision(12)));
  return {min: low, max: high, ticks};
}

function fit() {
  if (state.view === 'smith') { state.smithZoom = 1; state.smithPanX = 0; state.smithPanY = 0; }
  else { state.zoom = 1; state.pan = 0; }
  draw(); renderUI();
}
function clampSmithPan() {
  const limit = Math.max(0, 1 - 1 / state.smithZoom);
  state.smithPanX = Math.max(-limit, Math.min(limit, state.smithPanX));
  state.smithPanY = Math.max(-limit, Math.min(limit, state.smithPanY));
}
function smithGeometry(rect = canvas.getBoundingClientRect()) {
  const radius = Math.max(40, Math.min(rect.width - 110, rect.height - 80) / 2), cx = rect.width / 2, cy = rect.height / 2, scale = radius * state.smithZoom;
  return {radius,cx,cy,scale,toPoint:(re,im)=>({x:cx+(re-state.smithPanX)*scale,y:cy-(im-state.smithPanY)*scale})};
}
function smithZoomBy(factor, anchorX = .5, anchorY = .5) {
  const rect = canvas.getBoundingClientRect(), geometry = smithGeometry(rect), mouseX = anchorX * rect.width, mouseY = anchorY * rect.height;
  const worldX = state.smithPanX + (mouseX - geometry.cx) / geometry.scale, worldY = state.smithPanY - (mouseY - geometry.cy) / geometry.scale;
  state.smithZoom = Math.max(1, Math.min(30, state.smithZoom * factor));
  const newScale = geometry.radius * state.smithZoom;
  state.smithPanX = worldX - (mouseX - geometry.cx) / newScale;
  state.smithPanY = worldY + (mouseY - geometry.cy) / newScale;
  clampSmithPan(); draw(); renderUI();
}
function zoomBy(factor, anchor = .5, anchorY = .5) {
  if (state.view === 'smith') return smithZoomBy(factor, anchor, anchorY);
  const old = state.zoom; state.zoom = Math.max(1, Math.min(30, state.zoom * factor)); state.pan = (state.pan + anchor) * (state.zoom / old) - anchor; state.pan = Math.max(0, Math.min(state.zoom - 1, state.pan)); draw(); renderUI();
}

function nearestIndex(values, target) {
  if (!values.length) return -1;
  let low = 0, high = values.length - 1;
  while (low < high) { const mid = Math.floor((low + high) / 2); if (values[mid] < target) low = mid + 1; else high = mid; }
  if (low > 0 && Math.abs(values[low - 1] - target) <= Math.abs(values[low] - target)) return low - 1;
  return low;
}

function drawCartesian() {
  const rect = canvas.getBoundingClientRect(), dpr = Math.min(devicePixelRatio || 1, 2);
  if (canvas.width !== Math.round(rect.width * dpr) || canvas.height !== Math.round(rect.height * dpr)) { canvas.width = Math.round(rect.width * dpr); canvas.height = Math.round(rect.height * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = rect.width, h = rect.height;
  ctx.clearRect(0, 0, w, h);
  if (!state.files.length) return;
  const pad = {l:76,r:22,t:25,b:58}, pw = w - pad.l - pad.r, ph = h - pad.t - pad.b, xView = viewRange(), xSpan = xView.max - xView.min || 1, entries = visibleEntries();
  const values = [];
  entries.forEach(({file, series}) => file.x.forEach((x, i) => { if (x >= xView.min && x <= xView.max && Number.isFinite(series.values[i])) values.push(series.values[i]); }));
  let dataMin = values.length ? Math.min(...values) : 0, dataMax = values.length ? Math.max(...values) : 1;
  if (dataMin === dataMax) { dataMin -= 1; dataMax += 1; }
  const margin = (dataMax - dataMin) * .06, yScale = niceTicks(dataMin - margin, dataMax + margin, 5, true), yMin = yScale.min, yMax = yScale.max, xScale = niceTicks(xView.min, xView.max, 7, false);
  ctx.font = '12px Inter,system-ui'; ctx.strokeStyle = '#24303b'; ctx.fillStyle = '#7f909d'; ctx.lineWidth = 1;
  yScale.ticks.forEach(value => { const y = pad.t + (yMax - value) / (yMax - yMin) * ph; ctx.beginPath(); ctx.moveTo(pad.l,y); ctx.lineTo(w-pad.r,y); ctx.stroke(); ctx.textAlign='right'; ctx.fillText(fmt(value),pad.l-10,y+4); });
  xScale.ticks.forEach(value => { const x = pad.l + (value - xView.min) / xSpan * pw; ctx.beginPath(); ctx.moveTo(x,pad.t); ctx.lineTo(x,h-pad.b); ctx.stroke(); ctx.textAlign='center'; ctx.fillText(fmt(value),x,h-pad.b+24); });
  const xUnits = [...new Set(state.files.map(file => file.xUnit || 'X'))], valueUnits = [...new Set(entries.map(({series}) => series.unit || 'value'))];
  const xLabel = xUnits.length === 1 && xUnits[0] !== 'X' ? `Frequency (${xUnits[0]})` : xUnits.length > 1 ? 'X (mixed scales)' : 'X';
  const yLabel = valueUnits.length === 1 && valueUnits[0] !== 'value' ? `Value (${valueUnits[0]})` : valueUnits.length > 1 ? 'Value (mixed units)' : 'Value';
  ctx.fillStyle='#a8b5bf'; ctx.font='600 12px Inter,system-ui'; ctx.textAlign='center'; ctx.fillText(xLabel,pad.l+pw/2,h-12); ctx.save(); ctx.translate(17,pad.t+ph/2); ctx.rotate(-Math.PI/2); ctx.fillText(yLabel,0,0); ctx.restore();
  if (!entries.length) { ctx.fillStyle='#91a1ad'; ctx.font='15px Inter,system-ui'; ctx.fillText('Select parameters from the workspace to compare them',pad.l+pw/2,pad.t+ph/2); return; }
  entries.forEach(({file, series}) => { ctx.strokeStyle=series.color; ctx.lineWidth=1.8; ctx.beginPath(); let begun=false; for(let i=0;i<file.x.length;i++){const xValue=file.x[i],value=series.values[i];if(xValue<xView.min||xValue>xView.max||!Number.isFinite(value)){if(xValue>xView.max)break;begun=false;continue}const x=pad.l+(xValue-xView.min)/xSpan*pw,y=pad.t+(yMax-value)/(yMax-yMin)*ph;if(!begun){ctx.moveTo(x,y);begun=true}else ctx.lineTo(x,y)}ctx.stroke(); });
  if (state.markersEnabled) {
    ctx.save();
    state.markers.forEach((marker, index) => {
      if (marker.frequency < xView.min || marker.frequency > xView.max) return;
      const x = pad.l + (marker.frequency - xView.min) / xSpan * pw;
      ctx.setLineDash([5,4]); ctx.strokeStyle='#ffc857cc'; ctx.lineWidth=1.2; ctx.beginPath(); ctx.moveTo(x,pad.t); ctx.lineTo(x,h-pad.b); ctx.stroke();
      ctx.setLineDash([]); ctx.fillStyle='#ffc857'; ctx.font='700 11px Inter,system-ui'; ctx.textAlign='left'; ctx.fillText(`M${index + 1}`,x+5,pad.t+13);
    });
    ctx.restore();
  }
  if (state.hoverX !== null) { const crossX=pad.l+(state.hoverX-xView.min)/xSpan*pw; ctx.setLineDash([4,4]);ctx.strokeStyle='#dce8ef99';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(crossX,pad.t);ctx.lineTo(crossX,h-pad.b);if(state.hoverY!==null){ctx.moveTo(pad.l,state.hoverY);ctx.lineTo(w-pad.r,state.hoverY)}ctx.stroke();ctx.setLineDash([]);entries.forEach(({file,series})=>{const i=nearestIndex(file.x,state.hoverX),value=series.values[i],actualX=file.x[i];if(!Number.isFinite(value)||actualX<xView.min||actualX>xView.max)return;const x=pad.l+(actualX-xView.min)/xSpan*pw,y=pad.t+(yMax-value)/(yMax-yMin)*ph;ctx.fillStyle=series.color;ctx.beginPath();ctx.arc(x,y,3.5,0,Math.PI*2);ctx.fill();}); }
}

function drawSmith() {
  const rect=canvas.getBoundingClientRect(),dpr=Math.min(devicePixelRatio||1,2);
  if(canvas.width!==Math.round(rect.width*dpr)||canvas.height!==Math.round(rect.height*dpr)){canvas.width=Math.round(rect.width*dpr);canvas.height=Math.round(rect.height*dpr)}
  ctx.setTransform(dpr,0,0,dpr,0,0);const w=rect.width,h=rect.height;ctx.clearRect(0,0,w,h);if(!state.files.length)return;
  const {radius,cx,cy,scale,toPoint}=smithGeometry(rect),entries=smithEntries(),center=toPoint(0,0);
  ctx.save();ctx.beginPath();ctx.arc(center.x,center.y,scale,0,Math.PI*2);ctx.clip();ctx.strokeStyle='#26343f';ctx.lineWidth=1;
  ctx.beginPath();ctx.moveTo(center.x-scale,center.y);ctx.lineTo(center.x+scale,center.y);ctx.stroke();
  [0,.2,.5,1,2,5].forEach(r=>{const rr=scale/(1+r),point=toPoint(r/(1+r),0);ctx.beginPath();ctx.arc(point.x,point.y,rr,0,Math.PI*2);ctx.stroke()});
  [.2,.5,1,2,5].forEach(x=>{[1,-1].forEach(sign=>{const point=toPoint(1,sign/x);ctx.beginPath();ctx.arc(point.x,point.y,scale/x,0,Math.PI*2);ctx.stroke()})});ctx.restore();
  ctx.strokeStyle='#70818e';ctx.lineWidth=1.5;ctx.beginPath();ctx.arc(center.x,center.y,scale,0,Math.PI*2);ctx.stroke();
  ctx.save();ctx.beginPath();ctx.rect(0,0,w,h);ctx.clip();ctx.fillStyle='#82929e';ctx.font='11px Inter,system-ui';ctx.textAlign='center';[0,.2,.5,1,2,5].forEach(r=>{const point=toPoint((r-1)/(r+1),0);ctx.fillText(String(r),point.x,point.y+15)});const infinity=toPoint(1,0);ctx.fillText('∞',infinity.x-2,infinity.y+15);ctx.restore();ctx.font='600 12px Inter,system-ui';ctx.fillStyle='#a8b5bf';ctx.textAlign='center';ctx.fillText('Normalized impedance Smith chart',cx,h-14);
  if(!entries.length){ctx.fillStyle='#91a1ad';ctx.font='15px Inter,system-ui';ctx.fillText('Select a complex S-parameter from the workspace',cx,Math.max(24,center.y-scale-18));return}
  entries.forEach(({item,color})=>{ctx.strokeStyle=color;ctx.lineWidth=1.9;ctx.beginPath();let begun=false;item.values.forEach(value=>{if(!Number.isFinite(value.re)||!Number.isFinite(value.im)){begun=false;return}const point=toPoint(value.re,value.im);if(!begun){ctx.moveTo(point.x,point.y);begun=true}else ctx.lineTo(point.x,point.y)});ctx.stroke()});
  if(state.markersEnabled){
    state.markers.forEach((marker,markerIndex)=>{
      entries.forEach(({file,item},entryIndex)=>{
        const index=nearestIndex(file.x,marker.frequency),value=item.values[index];if(!value)return;const point=toPoint(value.re,value.im);
        ctx.fillStyle='#0b1016';ctx.strokeStyle='#ffc857';ctx.lineWidth=1.8;ctx.beginPath();ctx.arc(point.x,point.y,4.5,0,Math.PI*2);ctx.fill();ctx.stroke();
        if(entryIndex===0){ctx.fillStyle='#ffc857';ctx.font='700 11px Inter,system-ui';ctx.textAlign='left';ctx.fillText(`M${markerIndex+1}`,point.x+7,point.y-7)}
      })
    })
  }
  if(state.smithHover){const {item,index,color}=state.smithHover,value=item.values[index],point=toPoint(value.re,value.im);ctx.fillStyle=color;ctx.beginPath();ctx.arc(point.x,point.y,5,0,Math.PI*2);ctx.fill();ctx.strokeStyle='#fff';ctx.lineWidth=1.5;ctx.stroke()}
}

function draw(){if(state.view==='smith')drawSmith();else drawCartesian()}

function updateCartesianHover(event) {
  if (!state.files.length || state.drag) return;
  const rect=canvas.getBoundingClientRect(),pad={l:76,r:22,t:25,b:58},pw=rect.width-pad.l-pad.r,xView=viewRange(),px=Math.max(pad.l,Math.min(rect.width-pad.r,event.clientX-rect.left)),ratio=(px-pad.l)/Math.max(1,pw);
  state.hoverX=xView.min+ratio*(xView.max-xView.min);state.hoverY=Math.max(pad.t,Math.min(rect.height-pad.b,event.clientY-rect.top));
  const entries=visibleEntries(),tip=$('#chartTooltip'),xUnits=[...new Set(state.files.map(file=>file.xUnit).filter(Boolean))],xUnit=xUnits.length===1?xUnits[0]:'';
  tip.innerHTML=`<div class="tip-frequency">Cursor: ${fmtFrequency(state.hoverX,xUnit)}</div>`+entries.map(({file,series})=>{const i=nearestIndex(file.x,state.hoverX),actualX=file.x[i],value=series.values[i];return `<div class="tip-row"><span class="swatch" style="background:${series.color}"></span><span class="tip-label" title="${escapeHTML(file.name)}/${escapeHTML(series.name)}">${escapeHTML(file.name)}/${escapeHTML(series.name)}</span><span class="tip-value">${fmt(value)}${series.unit?' '+series.unit:''}<br><small>@ ${fmtFrequency(actualX,file.xUnit)}</small></span></div>`}).join('');
  tip.classList.toggle('show',entries.length>0);const left=event.clientX-rect.left+14,top=event.clientY-rect.top+14;tip.style.left=Math.max(10,Math.min(left,rect.width-tip.offsetWidth-10))+'px';tip.style.top=Math.max(10,Math.min(top,rect.height-tip.offsetHeight-10))+'px';draw();
}

function updateSmithHover(event){
  if(state.drag)return;
  const rect=canvas.getBoundingClientRect(),mouseX=event.clientX-rect.left,mouseY=event.clientY-rect.top,nearest=findNearestSmithPoint(event.clientX,event.clientY);
  state.smithHover=nearest;if(!nearest){$('#chartTooltip').classList.remove('show');draw();return}
  const {file,item,index,color}=nearest,value=item.values[index],magnitude=Math.hypot(value.re,value.im),db=20*Math.log10(Math.max(magnitude,1e-15)),angle=Math.atan2(value.im,value.re)*180/Math.PI,frequency=file.x[index],tip=$('#chartTooltip');
  tip.innerHTML=`<div class="tip-frequency">${fmtFrequency(frequency,file.xUnit)}</div><div class="tip-row"><span class="swatch" style="background:${color}"></span><span class="tip-label">${escapeHTML(file.name)}/${escapeHTML(item.name)}</span><span class="tip-value">${fmt(db)} dB<br>${fmt(angle)}°</span></div><div class="tip-row"><span></span><span class="tip-label">Complex value</span><span class="tip-value">${fmt(value.re)} ${value.im<0?'−':'+'} j${fmt(Math.abs(value.im))}</span></div>`;
  tip.classList.add('show');const left=mouseX+14,top=mouseY+14;tip.style.left=Math.max(10,Math.min(left,rect.width-tip.offsetWidth-10))+'px';tip.style.top=Math.max(10,Math.min(top,rect.height-tip.offsetHeight-10))+'px';draw();
}

function updateHover(event){if(state.view==='smith')updateSmithHover(event);else updateCartesianHover(event)}

function setView(view){state.view=view;state.hoverX=null;state.smithHover=null;$('#chartTooltip').classList.remove('show');renderUI();draw()}

$('#openBtn').onclick = $('#dropOpen').onclick = () => $('#fileInput').click();
$('#fileInput').onchange = event => { loadFiles(event.target.files); event.target.value=''; };
$('#sampleBtn').onclick = sample;
$('#clearBtn').onclick = clearWorkspace;
$('#search').oninput = renderUI;
$('#cartesianBtn').onclick=()=>setView('cartesian');$('#smithBtn').onclick=()=>setView('smith');
$('#markersBtn').onclick=()=>{state.markersEnabled=!state.markersEnabled;renderUI();draw()};
$('#clearMarkers').onclick=()=>{state.markers=[];renderMarkerTable();draw();toast('All markers cleared')};
$('#toggleAll').onclick = () => { if(state.view==='smith'){const items=state.files.flatMap(file=>(file.smith||[]).map(item=>({file,item}))),any=smithEntries().length>0;items.forEach(({file,item})=>item.seriesIndices.forEach((index,position)=>{file.series[index].visible=!any&&position===0}));}else{const series=allSeries(),any=series.some(item=>item.visible);series.forEach(item=>item.visible=!any)}renderUI();draw(); };
$('#zoomIn').onclick=()=>zoomBy(1.45);$('#zoomOut').onclick=()=>zoomBy(1/1.45);$('#fitBtn').onclick=$('#resetBtn').onclick=fit;
canvas.addEventListener('wheel',event=>{if(!state.files.length)return;event.preventDefault();const rect=canvas.getBoundingClientRect();zoomBy(event.deltaY<0?1.18:1/1.18,(event.clientX-rect.left)/rect.width,(event.clientY-rect.top)/rect.height)},{passive:false});
canvas.onmousedown=event=>{state.drag=true;state.dragMoved=false;state.dragStartX=state.lastX=event.clientX;state.dragStartY=state.lastY=event.clientY;$('#chartTooltip').classList.remove('show');canvas.classList.add('dragging')};
window.onmouseup=event=>{const wasDragging=state.drag,moved=state.dragMoved,view=state.view,clientX=event.clientX,clientY=event.clientY;state.drag=false;canvas.classList.remove('dragging');if(wasDragging&&!moved&&event.button===0&&state.markersEnabled){clearTimeout(state.pendingMarkerTimer);state.pendingMarkerTimer=setTimeout(()=>addMarkerFromPoint(clientX,clientY,view),180)}};
window.onmousemove=event=>{if(!state.drag)return;if(Math.hypot(event.clientX-state.dragStartX,event.clientY-state.dragStartY)>4)state.dragMoved=true;if(state.view==='smith'){if(state.smithZoom<=1)return;const {scale}=smithGeometry();state.smithPanX-=(event.clientX-state.lastX)/scale;state.smithPanY+=(event.clientY-state.lastY)/scale;clampSmithPan();state.lastX=event.clientX;state.lastY=event.clientY;draw();return}if(state.zoom<=1)return;state.pan=Math.max(0,Math.min(state.zoom-1,state.pan-(event.clientX-state.lastX)/canvas.clientWidth*state.zoom));state.lastX=event.clientX;draw()};
canvas.addEventListener('mousemove',updateHover);canvas.addEventListener('mouseleave',()=>{state.hoverX=null;state.hoverY=null;state.smithHover=null;$('#chartTooltip').classList.remove('show');draw()});canvas.ondblclick=()=>{clearTimeout(state.pendingMarkerTimer);fit()};
const dropzone=$('#dropzone');['dragenter','dragover'].forEach(name=>window.addEventListener(name,event=>{event.preventDefault();dropzone.classList.add('dragover')}));['dragleave','drop'].forEach(name=>window.addEventListener(name,event=>{event.preventDefault();dropzone.classList.remove('dragover')}));window.addEventListener('drop',event=>loadFiles(event.dataTransfer.files));
new ResizeObserver(draw).observe(canvas);renderUI();draw();
