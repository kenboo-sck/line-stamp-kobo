/* LINEスタンプ工房 — 計算・描画ロジック（画面に依存しない部分） */
(function (root) {
  'use strict';

  const STICKER_SIZE = { w: 370, h: 320, margin: 10 };
  const MAIN = { w: 240, h: 240 };
  const TAB = { w: 96, h: 74 };
  const SET_COUNTS = [8, 16, 24, 32, 40];
  // 作るものの種類ごとの規格（スタンプ：creator.line.me/ja/guideline/sticker/、絵文字：/guideline/emoji/）
  const KINDS = {
    sticker: { name: 'スタンプ', w: 370, h: 320, margin: 10, exact: false, counts: SET_COUNTS, zipBytes: 60 * 1024 * 1024,
      hasMain: true, zip: 'line_stamps.zip', fileName: (i) => String(i + 1).padStart(2, '0') + '.png' },
    emoji: { name: '絵文字', w: 180, h: 180, margin: 0, exact: true, counts: Array.from({ length: 33 }, (_, i) => i + 8),
      zipBytes: 20 * 1024 * 1024, hasMain: false, zip: 'line_emoji.zip', fileName: (i) => String(i + 1).padStart(3, '0') + '.png' },
  };

  // ---------- 背景透明化 ----------
  // 画像の外周から「白に近い色」をたどって透明にする。キャラ内部の白は残る。
  function removeWhiteBg(data, w, h, tolerance) {
    const thr = Math.max(0, Math.min(100, tolerance)) * 1.5; // 0〜150
    const n = w * h;
    // もともと背景が透明な絵か（外周の半分以上が透明）。透明な絵の白フチは絵の一部なので消さない
    let edge = 0, clear = 0;
    const cnt = (p) => { edge++; if (data[p * 4 + 3] < 10) clear++; };
    for (let x = 0; x < w; x++) { cnt(x); cnt((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { cnt(y * w); cnt(y * w + w - 1); }
    const alreadyClear = clear * 2 >= edge;
    // 白い紙の上に置いたときの見え方（透明度を考えた色）で「白に近いか」を判断する
    const isBg = (p) => {
      const i = p * 4, a = data[i + 3] / 255;
      if (a < 0.04) return true;
      if (alreadyClear && a >= 0.25) return false; // 透明な絵では、うすいもやだけ消す
      return (255 - data[i]) * a <= thr && (255 - data[i + 1]) * a <= thr && (255 - data[i + 2]) * a <= thr;
    };
    const seen = new Uint8Array(n);
    const queue = new Int32Array(n);
    let head = 0, tail = 0;
    const push = (p) => { if (!seen[p] && isBg(p)) { seen[p] = 1; queue[tail++] = p; } };
    for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
    while (head < tail) {
      const p = queue[head++];
      const x = p % w, y = (p - x) / w;
      if (x > 0) push(p - 1);
      if (x < w - 1) push(p + 1);
      if (y > 0) push(p - w);
      if (y < h - 1) push(p + w);
    }
    for (let p = 0; p < n; p++) if (seen[p]) data[p * 4 + 3] = 0;
    if (alreadyClear) return; // 透明な絵の輪郭はもともとなめらかなので、そのまま
    // 輪郭のなじませ：消えた部分に接する明るい画素を半透明にする
    for (let p = 0; p < n; p++) {
      if (seen[p]) continue;
      const x = p % w, y = (p - x) / w;
      const touches = (x > 0 && seen[p - 1]) || (x < w - 1 && seen[p + 1]) ||
        (y > 0 && seen[p - w]) || (y < h - 1 && seen[p + w]);
      if (!touches) continue;
      const i = p * 4;
      const minC = Math.min(data[i], data[i + 1], data[i + 2]);
      if (minC > 200) data[i + 3] = Math.min(data[i + 3], 140);
    }
  }

  function trimBounds(data, w, h) {
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 0) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
    if (x1 < 0) return null;
    return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }

  // 絵のある範囲。小さな点やほとんど見えないもやは「ゴミ」とみなして数えない（絵が縮まないように）。データは書きかえない
  // paint：ペンで描いた線（同じ大きさの画素）。小さくてもゴミにしない
  const SPECK_ALPHA = 16, SPECK_RATE = 0.0005;
  function contentBounds(data, w, h, paint) {
    const n = w * h, seen = new Uint8Array(n), stack = new Int32Array(n), comps = [];
    let total = 0;
    for (let s = 0; s < n; s++) {
      if (seen[s] || data[s * 4 + 3] <= SPECK_ALPHA) continue;
      const c = { size: 0, pen: false, x0: w, y0: h, x1: -1, y1: -1 };
      let top = 0; stack[top++] = s; seen[s] = 1;
      while (top) {
        const p = stack[--top], x = p % w, y = (p - x) / w;
        c.size++;
        if (paint && paint[p * 4 + 3] > 0) c.pen = true;
        if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x;
        if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
        for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++) for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) {
          const q = ny * w + nx;
          if (!seen[q] && data[q * 4 + 3] > SPECK_ALPHA) { seen[q] = 1; stack[top++] = q; }
        }
      }
      total += c.size; comps.push(c);
    }
    const keep = comps.filter((c) => c.pen || c.size >= total * SPECK_RATE);
    if (!keep.length) return trimBounds(data, w, h);
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (const c of keep) { x0 = Math.min(x0, c.x0); y0 = Math.min(y0, c.y0); x1 = Math.max(x1, c.x1); y1 = Math.max(y1, c.y1); }
    return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }

  function fitRect(srcW, srcH, boxW, boxH) {
    const s = Math.min(boxW / srcW, boxH / srcH);
    const w = srcW * s, h = srcH * s;
    return { w, h, x: (boxW - w) / 2, y: (boxH - h) / 2 };
  }

  // 絵（b：絵のある範囲）を、スタンプのどこにどの大きさで置くか。renderSticker の置き方と同じ計算。
  // 絵の点 p は、スタンプの上では p * k + (x, y) にくる。inner：書き出しで切れない範囲。over：そこからはみ出すか
  function placeImage(b, spec, st) {
    const m = spec.margin || 0, iw = spec.w - m * 2, ih = spec.h - m * 2;
    const k = fitRect(b.w, b.h, iw, ih).w / b.w * (st.scale || 1);
    const lim = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    let ox = lim(spec.w / 2 + (st.ix || 0), m, spec.w - m) - spec.w / 2;
    const oy = lim(spec.h / 2 + (st.iy || 0), m, spec.h - m) - spec.h / 2;
    if (st.flip) ox = -ox;   // 編集画面では反転する前の向きで見せる
    const x = spec.w / 2 + ox - (b.x + b.w / 2) * k, y = spec.h / 2 + oy - (b.y + b.h / 2) * k;
    const inner = { x: m, y: m, w: iw, h: ih }, e = 0.5;
    const over = b.x * k + x < m - e || b.y * k + y < m - e ||
      (b.x + b.w) * k + x > m + iw + e || (b.y + b.h) * k + y > m + ih + e;
    return { k, x, y, inner, over };
  }

  // コマ割り画像を等分する。境目に隣のコマが入り込まないよう、各コマの外側を少し削る。
  function splitGrid(w, h, cols, rows, insetRatio) {
    if (cols * rows === 1) return [{ x: 0, y: 0, w, h }];
    const out = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const x0 = Math.round((w * c) / cols), x1 = Math.round((w * (c + 1)) / cols);
      const y0 = Math.round((h * r) / rows), y1 = Math.round((h * (r + 1)) / rows);
      const ix = Math.round((x1 - x0) * insetRatio), iy = Math.round((y1 - y0) * insetRatio);
      out.push({ x: x0 + ix, y: y0 + iy, w: x1 - x0 - ix * 2, h: y1 - y0 - iy * 2 });
    }
    return out;
  }

  function evenSize(n) { return n % 2 === 0 ? n : n - 1; }

  // ---------- ZIP（無圧縮） ----------
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function makeZip(files) {
    const enc = new TextEncoder();
    const DOS_TIME = 0, DOS_DATE = (2026 - 1980) << 9 | 1 << 5 | 1;
    const locals = [], centrals = [];
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name);
      const crc = crc32(f.data), size = f.data.length;
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0, true);
      lh.setUint16(8, 0, true); lh.setUint16(10, DOS_TIME, true); lh.setUint16(12, DOS_DATE, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, size, true); lh.setUint32(22, size, true);
      lh.setUint16(26, name.length, true); lh.setUint16(28, 0, true);
      locals.push(new Uint8Array(lh.buffer), name, f.data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true);
      ch.setUint16(8, 0, true); ch.setUint16(10, 0, true); ch.setUint16(12, DOS_TIME, true);
      ch.setUint16(14, DOS_DATE, true); ch.setUint32(16, crc, true); ch.setUint32(20, size, true);
      ch.setUint32(24, size, true); ch.setUint16(28, name.length, true);
      ch.setUint32(42, offset, true);
      centrals.push(new Uint8Array(ch.buffer), name);
      offset += 30 + name.length + size;
    }
    const cdSize = centrals.reduce((s, a) => s + a.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true); end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
    const parts = [...locals, ...centrals, new Uint8Array(end.buffer)];
    const out = new Uint8Array(parts.reduce((s, a) => s + a.length, 0));
    let pos = 0;
    for (const a of parts) { out.set(a, pos); pos += a.length; }
    return out;
  }

  // ---------- 定番フレーズ ----------
  // [文字, 文字色, 飾り]
  const PHRASE_STYLES = [
    ['ありがとう', '#ff6b8b', 'heart'], ['おはよう', '#ff9f1c', 'sparkle'], ['おやすみ', '#5b6bd6', 'none'],
    ['OK!', '#2bb673', 'sparkle'], ['了解です', '#2f80ed', 'none'], ['ごめんね', '#7a7fd1', 'sweat'],
    ['よろしく', '#ff7a59', 'sparkle'], ['おつかれさま', '#3aa6a0', 'none'], ['すごい！', '#ff9f1c', 'surprise'],
    ['がんばれ!', '#e94b3c', 'sparkle'], ['いいね!', '#2bb673', 'heart'], ['うれしい!', '#ff6b8b', 'heart'],
    ['大好き', '#ff4f7b', 'heart'], ['なるほど', '#2f80ed', 'none'], ['ちょっと待って', '#7a7fd1', 'sweat'],
    ['今から行くね', '#3aa6a0', 'none'], ['おめでとう!', '#ff7a59', 'sparkle'], ['ありがとうございます', '#ff6b8b', 'heart'],
    ['えっ!?', '#e94b3c', 'surprise'], ['ぴえん', '#5b9bd5', 'sweat'], ['笑', '#ff9f1c', 'none'],
    ['ファイト!', '#e94b3c', 'sparkle'], ['お願い!', '#ff7a59', 'sweat'], ['まかせて!', '#2f80ed', 'sparkle'],
    ['ドンマイ', '#3aa6a0', 'none'], ['楽しみ!', '#ff6b8b', 'sparkle'], ['おかえり', '#ff9f1c', 'heart'],
    ['ただいま', '#2bb673', 'none'], ['いってきます', '#2f80ed', 'sparkle'], ['いってらっしゃい', '#3aa6a0', 'heart'],
    ['了解!', '#2bb673', 'none'], ['はーい', '#ff9f1c', 'none'], ['ムリ…', '#7a7fd1', 'sweat'],
    ['ねむい…', '#5b6bd6', 'sweat'], ['おなかすいた', '#ff7a59', 'none'], ['やったー!', '#ff9f1c', 'sparkle'],
    ['さすが!', '#e94b3c', 'sparkle'], ['よろしくお願いします', '#ff7a59', 'none'], ['また明日', '#5b6bd6', 'none'],
    ['ばいばい', '#3aa6a0', 'heart'], ['もう!', '#e94b3c', 'anger'], ['怒ってないよ', '#e94b3c', 'anger'],
  ];
  const PHRASES = PHRASE_STYLES.map((p) => p[0]);

  function defaultSticker(imageId) {
    return { imageId, text: '', textColor: '#ff7a59', strokeColor: '#ffffff', fontSize: 56,
      textPos: 'bottom', flip: false, scale: 1, deco: 'none' };
  }

  // 文字のスタイル（見た目と位置）。コピー・貼り付けで写す項目と、未設定のときの値
  const STYLE_DEFAULTS = { textColor: '#ff7a59', strokeColor: '#ffffff', outline: 'single', outerColor: '#333333', fontSize: 56,
    letterSpacing: 0, lineGap: 1, rotate: 0, textBehind: false, textPos: 'bottom', tx: 0, ty: 0 };
  function copyStyle(st) {
    const out = {};
    for (const k of Object.keys(STYLE_DEFAULTS)) out[k] = st[k] === undefined ? STYLE_DEFAULTS[k] : st[k];
    return out;
  }
  function applyStyle(st, style) {
    Object.assign(st, copyStyle(style));
    st.colorSet = true; st.spacingSet = true;   // 貼り付けた設定を、引き継ぎで上書きしない
    return st;
  }

  // opts.words が true のときだけ定番の言葉と飾りを入れる（初期は絵だけ）
  function autoFill(count, imageIds, opts) {
    if (!imageIds.length) return [];
    const words = !!(opts && opts.words);
    const out = [];
    for (let i = 0; i < count; i++) {
      const s = defaultSticker(imageIds[i % imageIds.length]);
      if (words) {
        const [text, color, deco] = PHRASE_STYLES[i % PHRASE_STYLES.length];
        s.text = text; s.textColor = color; s.deco = deco;
      }
      // 同じ絵が2周目以降に出るときは左右反転して変化をつける
      s.flip = Math.floor(i / imageIds.length) % 2 === 1;
      s.textPos = i % 5 === 4 ? 'top' : 'bottom';
      out.push(s);
    }
    return out;
  }

  // a番とb番のスタンプを入れ替える。メイン・タブの印はスタンプについていく。選択はb番へ。
  function swapStickers(st, a, b) {
    const n = st.stickers.length;
    if (a === b || a < 0 || b < 0 || a >= n || b >= n) return false;
    [st.stickers[a], st.stickers[b]] = [st.stickers[b], st.stickers[a]];
    const follow = (k) => (k === a ? b : k === b ? a : k);
    st.mainIdx = follow(st.mainIdx); st.tabIdx = follow(st.tabIdx);
    st.sel = b;
    return true;
  }

  // ---------- きれいに切る ----------
  // profile: 線ごとのインク量。n 等分の各位置の近く（1コマの幅の ±window）で、
  // いちばんインクの少ない線の連なりのうち、最も長いもの（同じ長さなら等分位置に近いもの）の真ん中で切る
  function findCuts(profile, n, window) {
    const L = profile.length, step = L / n, win = (window || 0.4) * step, cuts = [];
    for (let k = 1; k < n; k++) {
      const e = Math.round(k * step);
      const lo = Math.max(1, Math.round(e - win)), hi = Math.min(L - 1, Math.round(e + win));
      let m = Infinity;
      for (let i = lo; i <= hi; i++) m = Math.min(m, profile[i]);
      let best = null;
      for (let i = lo; i <= hi; i++) {
        if (profile[i] !== m) continue;
        let j = i; while (j + 1 <= hi && profile[j + 1] === m) j++;
        const c = Math.floor((i + j) / 2), len = j - i + 1;
        if (!best || len > best.len || (len === best.len && Math.abs(c - e) < Math.abs(best.c - e))) best = { c, len };
        i = j;
      }
      cuts.push(best.c);
    }
    return cuts;
  }

  // 白い紙に描かれたコマ割りシートを、白いすき間で切る（行ごとに列の切れ目を探す）
  function smartSplit(data, w, h, cols, rows) {
    const ink = (x, y) => {
      const i = (y * w + x) * 4;
      return data[i + 3] > 16 && Math.min(data[i], data[i + 1], data[i + 2]) < 230;
    };
    const rowProf = new Array(h).fill(0);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (ink(x, y)) rowProf[y]++;
    const ys = [0, ...(rows > 1 ? findCuts(rowProf, rows) : []), h];
    const out = [];
    for (let r = 0; r < rows; r++) {
      const y0 = ys[r], y1 = ys[r + 1];
      const colProf = new Array(w).fill(0);
      for (let y = y0; y < y1; y++) for (let x = 0; x < w; x++) if (ink(x, y)) colProf[x]++;
      const xs = [0, ...(cols > 1 ? findCuts(colProf, cols) : []), w];
      for (let c = 0; c < cols; c++) out.push({ x: xs[c], y: y0, w: xs[c + 1] - xs[c], h: y1 - y0 });
    }
    return out;
  }

  // シート全体でキャラ（絵の固まり）を見分けて、どのコマのものかを決める。
  // 大きな固まり＝キャラも、小さな固まり（文字・飾り）も、中心が入っているコマのもの。
  // 返り値 { rects: コマごとの切り出し範囲, owner: 画素ごとの持ち主のコマ(-1 は背景) }。
  // 枠線で全部つながっている・キャラのいないコマがある、などで見分けられないときは null。
  function segmentSheet(data, w, h, cols, rows) {
    const a = new Uint8ClampedArray(data);
    removeWhiteBg(a, w, h, 12);
    const label = new Int32Array(w * h).fill(-1), comps = [], stack = [];
    for (let s = 0; s < w * h; s++) {
      if (label[s] >= 0 || a[s * 4 + 3] <= 16) continue;
      const id = comps.length, c = { size: 0, x0: w, y0: h, x1: 0, y1: 0, sx: 0, sy: 0 };
      comps.push(c); label[s] = id; stack.push(s);
      while (stack.length) {
        const p = stack.pop(), x = p % w, y = (p - x) / w;
        c.size++; c.sx += x; c.sy += y;
        if (x < c.x0) c.x0 = x; if (y < c.y0) c.y0 = y; if (x > c.x1) c.x1 = x; if (y > c.y1) c.y1 = y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const q = ny * w + nx;
          if (label[q] < 0 && a[q * 4 + 3] > 16) { label[q] = id; stack.push(q); }
        }
      }
    }
    if (!comps.length) return null;
    const cw = w / cols, ch = h / rows, n = cols * rows;
    const largest = Math.max(...comps.map((c) => c.size));
    const anchors = [], cellOf = new Int32Array(comps.length).fill(-1), count = new Array(n).fill(0);
    comps.forEach((c, i) => {
      if (c.size < largest * 0.2) return;
      if (c.x1 - c.x0 + 1 > cw * 1.5 || c.y1 - c.y0 + 1 > ch * 1.5) { anchors.length = 0; anchors.bad = true; return; }
      const col = Math.min(cols - 1, Math.floor(c.sx / c.size / cw)), row = Math.min(rows - 1, Math.floor(c.sy / c.size / ch));
      cellOf[i] = row * cols + col; count[cellOf[i]]++; anchors.push(i);
    });
    if (anchors.bad || count.some((k) => k === 0)) return null;
    // 小さな固まり（文字・飾り）は、中心があるコマのもの（近いキャラで決めると、上の段のキャラに取られて消えるため）
    comps.forEach((c, i) => {
      if (cellOf[i] >= 0) return;
      const col = Math.min(cols - 1, Math.floor(c.sx / c.size / cw)), row = Math.min(rows - 1, Math.floor(c.sy / c.size / ch));
      cellOf[i] = row * cols + col;
    });
    const owner = new Int32Array(w * h).fill(-1);
    for (let p = 0; p < w * h; p++) if (label[p] >= 0) owner[p] = cellOf[label[p]];
    const pad = Math.max(2, Math.round(Math.min(cw, ch) * 0.03));
    const rects = [];
    for (let k = 0; k < n; k++) {
      let x0 = w, y0 = h, x1 = 0, y1 = 0;
      comps.forEach((c, i) => {
        if (cellOf[i] !== k) return;
        x0 = Math.min(x0, c.x0); y0 = Math.min(y0, c.y0); x1 = Math.max(x1, c.x1); y1 = Math.max(y1, c.y1);
      });
      x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
      rects.push({ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 });
    }
    return { rects, owner };
  }

  // segmentSheet の結果から i 番目のコマを切り出す。ほかのコマの絵は白で消す（背景と同じ扱いになる）
  function cropCell(data, w, h, seg, i) {
    const R = seg.rects[i], out = new Uint8ClampedArray(R.w * R.h * 4);
    for (let y = 0; y < R.h; y++) {
      for (let x = 0; x < R.w; x++) {
        const p = (R.y + y) * w + (R.x + x), o = (y * R.w + x) * 4, own = seg.owner[p];
        if (own >= 0 && own !== i) { out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 255; continue; }
        out[o] = data[p * 4]; out[o + 1] = data[p * 4 + 1]; out[o + 2] = data[p * 4 + 2]; out[o + 3] = data[p * 4 + 3];
      }
    }
    return out;
  }

  // 背景を消したあとのコマから、端に触れている小さな固まり（隣のコマのかけら）を消す。
  // いちばん大きな固まり（キャラ本体）と、端に触れていない文字や飾りは残す。消した固まりの数を返す。
  function removeEdgeFragments(data, w, h) {
    const label = new Int32Array(w * h).fill(-1);
    const comps = [], stack = [];
    for (let s = 0; s < w * h; s++) {
      if (label[s] >= 0 || data[s * 4 + 3] <= 16) continue;
      const id = comps.length, comp = { size: 0, edge: false, px: [] };
      comps.push(comp); label[s] = id; stack.push(s);
      while (stack.length) {
        const p = stack.pop(), x = p % w, y = (p - x) / w;
        comp.size++; comp.px.push(p);
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) comp.edge = true;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const q = ny * w + nx;
          if (label[q] < 0 && data[q * 4 + 3] > 16) { label[q] = id; stack.push(q); }
        }
      }
    }
    if (comps.length < 2) return 0;
    let big = 0;
    comps.forEach((c, i) => { if (c.size > comps[big].size) big = i; });
    let removed = 0;
    comps.forEach((c, i) => {
      if (i === big || !c.edge) return;
      for (const p of c.px) data[p * 4] = data[p * 4 + 1] = data[p * 4 + 2] = data[p * 4 + 3] = 0;
      removed++;
    });
    return removed;
  }

  // ---------- 作業ファイル（.stamp） ----------
  const PROJECT_APP = 'line-stamp-kobo', PROJECT_VERSION = 1;
  // state: 画面の状態。pngs: { 画像id: PNGのbase64 }
  // masks: { 画像id: 消しゴムで消した所のPNG(base64) }、paints: { 画像id: ペンで描いた線のPNG(base64) }（無い絵は省く）
  function packProject(state, pngs, masks, paints) {
    return JSON.stringify({
      app: PROJECT_APP, version: PROJECT_VERSION, savedAt: new Date().toISOString(),
      state: { count: state.count, font: state.font, sel: state.sel, mainIdx: state.mainIdx,
        tabIdx: state.tabIdx, selImage: state.selImage, stickers: state.stickers, kind: state.kind || 'sticker',
        meta: state.meta || {}, checks: state.checks || {},
        mainArt: state.mainArt || null, tabArt: state.tabArt || null },
      images: state.images.map((i) => {
        const o = { id: i.id, name: i.name, tol: i.tol, clean: i.clean, png: pngs[i.id] };
        if (masks && masks[i.id]) o.mask = masks[i.id];
        if (paints && paints[i.id]) o.paint = paints[i.id];
        if (i.scale) o.scale = i.scale;   // 絵の大きさ（編集画面で決めた値）
        return o;
      }),
    });
  }

  function unpackProject(text) {
    let p;
    try { p = JSON.parse(text); } catch (e) { throw new Error('作業ファイルではありません'); }
    if (!p || p.app !== PROJECT_APP) throw new Error('作業ファイルではありません');
    if (p.version > PROJECT_VERSION) throw new Error('新しい版の道具で保存されたファイルです');
    if (!p.state || !Array.isArray(p.state.stickers) || !Array.isArray(p.images)) {
      throw new Error('作業ファイルが壊れています');
    }
    if (p.state.kind !== 'emoji') p.state.kind = 'sticker';
    return { state: p.state, images: p.images };
  }

  // ---------- 申請前チェック ----------
  // LINE Creators Market の規格（creator.line.me/ja/guideline/sticker/ より）
  const LIMITS = { creator: 50, title: 40, desc: 160, copyright: 50,
    fileBytes: 1024 * 1024, zipBytes: 60 * 1024 * 1024 };
  const no2 = (n) => String(n).padStart(2, '0');

  // LINE の数え方：全角は2文字、半角（英数字・記号・半角カナ）は1文字
  function lineTextLength(s) {
    let n = 0;
    for (const ch of String(s || '')) {
      const c = ch.codePointAt(0);
      n += (c <= 0x7e || (c >= 0xff61 && c <= 0xff9f)) ? 1 : 2;
    }
    return n;
  }
  const EMOJI = /(?![©®™])\p{Extended_Pictographic}/u;

  // meta: { creator, copyright, titleJa, descJa, titleEn, descEn }
  function checkMeta(meta) {
    const m = meta || {}, out = [];
    const err = (field, msg) => out.push({ level: 'error', field, msg });
    const len = (field, label, max) => {
      const v = m[field] || '', n = lineTextLength(v);
      if (n > max) err(field, `${label}が長すぎます（${n} / ${max}）`);
      if (EMOJI.test(v)) err(field, `${label}に絵文字は使えません`);
    };
    if (!(m.creator || '').trim()) err('creator', 'クリエイター名を入れてください');
    if (!(m.copyright || '').trim()) err('copyright', 'コピーライトを入れてください');
    else if (/[^\x20-\x7e]/.test(m.copyright)) err('copyright', 'コピーライトは半角の英数字で書いてください');
    const ja = (m.titleJa || '').trim() || (m.descJa || '').trim();
    const en = (m.titleEn || '').trim() || (m.descEn || '').trim();
    if (!ja && !en) err('titleJa', 'タイトルと説明文を入れてください');
    for (const [on, t, d, lang] of [[ja, 'titleJa', 'descJa', '日本語'], [en, 'titleEn', 'descEn', '英語']]) {
      if (!on) continue;
      if (!(m[t] || '').trim()) err(t, `${lang}のタイトルを入れてください`);
      if (!(m[d] || '').trim()) err(d, `${lang}の説明文を入れてください`);
    }
    len('creator', 'クリエイター名', LIMITS.creator);
    len('copyright', 'コピーライト', LIMITS.copyright);
    len('titleJa', '日本語のタイトル', LIMITS.title); len('descJa', '日本語の説明文', LIMITS.desc);
    len('titleEn', '英語のタイトル', LIMITS.title); len('descEn', '英語の説明文', LIMITS.desc);
    return out;
  }

  // 書き出した画像の画素を調べる。margin 内に色のある画素がいくつあるか、など。
  function analyzePixels(data, w, h, margin) {
    let opaque = 0, marginInk = 0, x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (data[(y * w + x) * 4 + 3] <= 16) continue;
        opaque++;
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (x < margin || y < margin || x >= w - margin || y >= h - margin) marginInk++;
      }
    }
    return { opaque, marginInk, total: w * h, inkW: Math.max(0, x1 - x0 + 1), inkH: Math.max(0, y1 - y0 + 1) };
  }

  // items: [{ no, label, kind:'sticker'|'main'|'tab', w, h, bytes, hasImage, key, pix }]
  // 返り値: [{ level:'error'|'warn'|'info', no, label, msg }]（no が null のものはセット全体の問題）
  // kind: 'sticker'（初期値）か 'emoji'
  function checkStickerSet(items, count, kind) {
    const K = KINDS[kind] || KINDS.sticker;
    const out = [];
    const add = (level, it, msg) => out.push({ level, no: it ? it.no : null, label: it ? it.label : '', msg });
    const MAXS = { sticker: K, main: MAIN, tab: TAB };
    const stickers = items.filter((i) => i.kind === 'sticker');
    if (!K.counts.includes(stickers.length)) {
      const range = K === KINDS.emoji ? '8〜40個にしてください' : `${K.counts.join('・')}個のどれかにしてください`;
      add('error', null, `${K.name}の数が${stickers.length}個です。${range}`);
    }
    const seen = new Map();
    let total = 0, wide = 0;
    for (const it of items) {
      total += it.bytes;
      const max = MAXS[it.kind];
      if (it.kind === 'sticker' && K.exact) { if (it.w !== max.w || it.h !== max.h) add('error', it, `大きさが${it.w}×${it.h}です（${max.w}×${max.h}にしてください）`); }
      else if (it.w > max.w || it.h > max.h) add('error', it, `大きさが${it.w}×${it.h}です（上限 ${max.w}×${max.h}）`);
      if (it.kind === 'sticker' && (it.w % 2 || it.h % 2)) add('error', it, `大きさは偶数にしてください（${it.w}×${it.h}）`);
      if (it.bytes > LIMITS.fileBytes) add('error', it, `ファイルが1MBを超えています（${(it.bytes / 1048576).toFixed(1)}MB）`);
      if (!it.pix.opaque) { add('error', it, '何も描かれていません'); continue; }
      if (it.pix.opaque / it.pix.total > 0.95) add('error', it, '背景が透明になっていません');
      if (it.kind !== 'sticker') continue;
      if (!it.hasImage) add('warn', it, `絵が入っていません（文字だけの${K.name}です）`);
      if (K.margin && it.pix.marginInk > 0) add('warn', it, `まわりの余白（${K.margin}px）に絵や文字がはみ出しています`);
      if (it.hasImage && it.pix.inkW) {
        const fw = it.pix.inkW / (K.w - K.margin * 2), fill = Math.max(fw, it.pix.inkH / (K.h - K.margin * 2));
        if (fill < 0.95) add('warn', it, `絵が小さめです（枠の${Math.floor(fill * 100)}%）。「絵の大きさ」で大きくできます`);
        else if (K.w > K.h && fw < 0.8) wide++;   // 高さはいっぱいで、横が余っている
      }
      if (seen.has(it.key)) add('warn', it, `${no2(seen.get(it.key))}番と同じ内容です`);
      else seen.set(it.key, it.no);
    }
    if (wide) add('info', null, `横が余っている絵が${wide}個あります。横長の絵にすると大きく見えます`);
    if (total > K.zipBytes) add('error', null, `ZIP全体が${K.zipBytes / 1048576}MBを超えています`);
    return out;
  }

  // ---------- 縦書き ----------
  const V_ROTATE = 'ー－—―〜～~…‥-=＝()（）「」『』【】[]［］<>＜＞';
  const V_SMALL = 'ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ';
  const V_PUNCT = '、。，．,.';
  // 縦書きでの1文字の描き方。dx/dy は文字の大きさに対する割合（右上へずらすのが正）。
  function verticalGlyph(ch) {
    if (V_ROTATE.includes(ch)) return { rotate: true, dx: 0, dy: 0 };
    if (V_PUNCT.includes(ch)) return { rotate: false, dx: 0.55, dy: -0.55 };
    if (V_SMALL.includes(ch)) return { rotate: false, dx: 0.08, dy: -0.08 };
    return { rotate: false, dx: 0, dy: 0 };
  }

  // ---------- 描画 ----------
  function heartPath(ctx, cx, cy, r) {
    ctx.beginPath();
    ctx.moveTo(cx, cy + r * 0.9);
    ctx.bezierCurveTo(cx - r * 1.4, cy - r * 0.1, cx - r * 0.7, cy - r * 1.2, cx, cy - r * 0.45);
    ctx.bezierCurveTo(cx + r * 0.7, cy - r * 1.2, cx + r * 1.4, cy - r * 0.1, cx, cy + r * 0.9);
    ctx.closePath();
  }

  function outlined(ctx, lw, fill, stroke) {
    ctx.lineJoin = 'round'; ctx.lineWidth = lw; ctx.strokeStyle = stroke; ctx.stroke();
    ctx.fillStyle = fill; ctx.fill();
  }

  function drawDeco(ctx, kind, cx, cy, r, fontFamily) {
    const lw = Math.max(2, r * 0.18);
    ctx.save();
    if (kind === 'heart') {
      heartPath(ctx, cx, cy, r); outlined(ctx, lw, '#ff4f7b', '#ffffff');
      heartPath(ctx, cx - r * 1.1, cy + r * 0.9, r * 0.5); outlined(ctx, lw * 0.7, '#ff8fab', '#ffffff');
    } else if (kind === 'sweat') {
      ctx.beginPath();
      ctx.moveTo(cx, cy - r);
      ctx.bezierCurveTo(cx + r * 0.9, cy, cx + r * 0.7, cy + r, cx, cy + r);
      ctx.bezierCurveTo(cx - r * 0.7, cy + r, cx - r * 0.9, cy, cx, cy - r);
      outlined(ctx, lw, '#7cc6f2', '#ffffff');
    } else if (kind === 'sparkle') {
      const star = (x, y, s) => {
        ctx.beginPath();
        ctx.moveTo(x, y - s);
        ctx.quadraticCurveTo(x, y, x + s, y); ctx.quadraticCurveTo(x, y, x, y + s);
        ctx.quadraticCurveTo(x, y, x - s, y); ctx.quadraticCurveTo(x, y, x, y - s);
        outlined(ctx, lw * 0.8, '#ffd23f', '#ffffff');
      };
      star(cx, cy, r); star(cx - r * 1.2, cy + r * 1.0, r * 0.55);
    } else if (kind === 'anger') {
      ctx.lineCap = 'round';
      const vein = (ang) => {
        ctx.save(); ctx.translate(cx, cy); ctx.rotate(ang);
        ctx.beginPath(); ctx.moveTo(r * 0.25, -r * 0.25);
        ctx.quadraticCurveTo(r * 0.3, -r * 0.9, r * 0.95, -r * 0.95);
        ctx.restore();
      };
      for (const pass of [['#ffffff', r * 0.55], ['#e94b3c', r * 0.28]]) {
        ctx.strokeStyle = pass[0]; ctx.lineWidth = pass[1];
        for (let k = 0; k < 4; k++) { vein(k * Math.PI / 2); ctx.stroke(); }
      }
    } else if (kind === 'surprise') {
      ctx.font = `900 ${r * 2}px ${fontFamily}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round'; ctx.lineWidth = r * 0.45; ctx.strokeStyle = '#ffffff';
      ctx.strokeText('!?', cx, cy); ctx.fillStyle = '#e94b3c'; ctx.fillText('!?', cx, cy);
    }
    ctx.restore();
  }

  // ctx: 2Dコンテキスト（w×hのキャンバス）。img: 切り抜き済みの絵（canvas/image）。
  function renderSticker(ctx, w, h, sticker, img, fontFamily, opts) {
    opts = opts || {};
    const base = opts.spec || STICKER_SIZE;   // 絵文字は KINDS.emoji（余白なし）
    const k = Math.min(w / base.w, h / base.h);
    const m = base.margin ? Math.max(2, Math.round(base.margin * k)) : 0;
    const iw = w - m * 2, ih = h - m * 2;
    ctx.clearRect(0, 0, w, h);
    const font = fontFamily || 'sans-serif';

    // 文字の大きさを決める（枠に収まらないなら縮める）。文字は絵の上に重ねる
    const text = opts.noText ? '' : (sticker.text || '').trim();
    const lines = text ? text.split('\n') : [];
    const vertical = sticker.textPos === 'right' || sticker.textPos === 'left';
    let fs = (sticker.fontSize || 56) * k;
    const ls = sticker.letterSpacing || 0;          // 字の間隔（文字の大きさに対する割合）
    const lg = sticker.lineGap || 1;                // 行の間隔（1＝標準）
    const outline = sticker.outline || 'single';    // フチの形：single / double（2重）/ shadow（影）
    const rot = (sticker.rotate || 0) * Math.PI / 180; // 文字の傾き
    const cs = Math.abs(Math.cos(rot)), sn = Math.abs(Math.sin(rot));
    const lineW = (l) => ctx.measureText(l).width + ls * fs * Math.max(0, [...l].length - 1);
    const padOf = () => fs * (outline === 'double' ? 0.27 : outline === 'shadow' ? 0.22 : 0.14);
    const cols = lines.map((l) => [...l]);
    const maxLen = cols.length ? Math.max(...cols.map((c) => c.length)) : 0;
    // 文字のかたまりの幅と高さ（フチの太さも含む）と、傾けたときの囲み
    const blockSize = () => {
      const pad = padOf();
      let bw, bh;
      if (vertical) {
        bw = (cols.length - 1) * fs * 1.15 * lg + fs * 1.15 + pad * 2;
        bh = (maxLen - 1) * fs * (1.05 + ls) + fs * 1.05 + pad * 2;
      } else {
        ctx.font = `800 ${fs}px ${font}`;
        bw = Math.max(...lines.map(lineW)) + pad * 2;
        bh = (lines.length - 1) * fs * 1.15 * lg + fs * 1.15 + pad * 2;
      }
      return { bw, bh, rw: bw * cs + bh * sn, rh: bw * sn + bh * cs };
    };
    let bw = 0, bh = 0, rw = 0, rh = 0;
    if (lines.length) {
      let b = blockSize();
      while ((b.rw > iw || b.rh > ih) && fs > 8) { fs -= 1; b = blockSize(); }
      ({ bw, bh, rw, rh } = b);
    }
    const clamp = (v, lo, hi) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));

    // 文字の真ん中の位置：「上・下・右・左」が最初の場所。そこから tx, ty だけずらし、枠の中で止める
    const res = {};
    let cx = w / 2, cy = h / 2;
    if (lines.length) {
      if (sticker.textPos === 'top') cy = m + rh / 2;
      else if (sticker.textPos === 'right') cx = w - m - rw / 2;
      else if (sticker.textPos === 'left') cx = m + rw / 2;
      else cy = h - m - rh / 2;
      const cx0 = cx, cy0 = cy;
      cx = clamp(cx0 + (sticker.tx || 0) * k, m + rw / 2, w - m - rw / 2);
      cy = clamp(cy0 + (sticker.ty || 0) * k, m + rh / 2, h - m - rh / 2);
      res.tx = (cx - cx0) / k; res.ty = (cy - cy0) / k;
      res.textBox = { x: cx - rw / 2, y: cy - rh / 2, w: rw, h: rh };
    }

    const drawImg = () => {
      // 絵（文字があっても小さくしない）。ix, iy だけずらせる（真ん中は枠の外へ出さない）
      if (img) {
        const r = fitRect(img.width, img.height, iw, ih);
        const s = sticker.scale || 1;
        const dw = r.w * s, dh = r.h * s;
        const icx0 = m + iw / 2, icy0 = m + ih / 2;
        const icx = clamp(icx0 + (sticker.ix || 0) * k, m, w - m), icy = clamp(icy0 + (sticker.iy || 0) * k, m, h - m);
        res.ix = (icx - icx0) / k; res.iy = (icy - icy0) / k;
        res.imgBox = { x: icx - dw / 2, y: icy - dh / 2, w: dw, h: dh };
        ctx.save();
        ctx.beginPath(); ctx.rect(m, m, iw, ih); ctx.clip();
        ctx.translate(icx, icy);
        if (sticker.flip) ctx.scale(-1, 1);
        ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
        ctx.restore();
      }

    };
    const drawDecoLayer = () => {
      // 飾り（文字と反対側の上の角）
      if (sticker.deco && sticker.deco !== 'none') {
        const r = 26 * k;
        const dy = sticker.textPos === 'top' && lines.length ? m + rh + r : m + r * 1.1;
        // 文字が右に縦書きのときは、飾りを左上に置く
        const dx = sticker.textPos === 'right' && lines.length ? m + r * 1.2 : w - m - r * 1.2;
        drawDeco(ctx, sticker.deco, dx, dy, r, font);
      }

    };
    const drawText = () => {
      // 文字：1文字（または1行）ずつの置き場所を決めてから、フチ→中の色の順に描く
      if (lines.length) {
        ctx.save();
        ctx.translate(cx, cy); if (rot) ctx.rotate(rot);
        ctx.font = `800 ${fs}px ${font}`;
        ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
        const pad = padOf(), glyphs = [];
        if (vertical) {
          const step = fs * (1.05 + ls);
          cols.forEach((chars, ci) => {
            const x = bw / 2 - pad - fs * 1.15 / 2 - fs * 1.15 * lg * ci;
            chars.forEach((ch, j) => {
              const g = verticalGlyph(ch);
              glyphs.push({ ch, x: x + g.dx * fs, y: (j - (chars.length - 1) / 2) * step + g.dy * fs, rotate: g.rotate, align: 'center' });
            });
          });
        } else {
          const top = -bh / 2 + pad;
          lines.forEach((line, i) => {
            const y = top + fs * 1.15 / 2 + fs * 1.15 * lg * i;
            if (!ls) { glyphs.push({ ch: line, x: 0, y, align: 'center' }); return; }
            // 字の間隔があるときは1文字ずつ並べる
            let x = -lineW(line) / 2;
            for (const ch of line) { glyphs.push({ ch, x, y, align: 'left' }); x += ctx.measureText(ch).width + ls * fs; }
          });
        }
        const pass = (fn) => glyphs.forEach((g) => {
          ctx.save(); ctx.translate(g.x, g.y); if (g.rotate) ctx.rotate(Math.PI / 2);
          ctx.textAlign = g.align; fn(g.ch); ctx.restore();
        });
        const outer = sticker.outerColor || '#333333';
        if (outline === 'shadow') {
          ctx.save(); ctx.translate(fs * 0.07, fs * 0.07);
          ctx.lineWidth = fs * 0.28; ctx.strokeStyle = outer; ctx.fillStyle = outer;
          pass((ch) => ctx.strokeText(ch, 0, 0)); pass((ch) => ctx.fillText(ch, 0, 0));
          ctx.restore();
        }
        if (outline === 'double') { ctx.lineWidth = fs * 0.54; ctx.strokeStyle = outer; pass((ch) => ctx.strokeText(ch, 0, 0)); }
        // フチを全部描いてから中の色を描く（隣の文字のフチが重ならないように）
        ctx.lineWidth = fs * 0.28; ctx.strokeStyle = sticker.strokeColor || '#ffffff';
        pass((ch) => ctx.strokeText(ch, 0, 0));
        ctx.fillStyle = sticker.textColor || '#333333';
        pass((ch) => ctx.fillText(ch, 0, 0));
        ctx.restore();
      }
    };
    // 重なり順：ふつうは 絵→飾り→文字。「文字を絵の後ろに」のときは 文字→絵→飾り
    if (sticker.textBehind) { drawText(); drawImg(); drawDecoLayer(); }
    else { drawImg(); drawDecoLayer(); drawText(); }
    return res;
  }

  const api = { STYLE_DEFAULTS, copyStyle, applyStyle, STICKER_SIZE, MAIN, TAB, SET_COUNTS, KINDS, removeWhiteBg, trimBounds, contentBounds, fitRect, placeImage, splitGrid, evenSize, verticalGlyph, packProject, unpackProject,
    crc32, makeZip, PHRASES, PHRASE_STYLES, defaultSticker, autoFill, swapStickers, renderSticker,
    LIMITS, lineTextLength, checkMeta, analyzePixels, checkStickerSet, findCuts, smartSplit, removeEdgeFragments, segmentSheet, cropCell };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.StampCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
