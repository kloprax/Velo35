/* ==========================================================================
   VELO35 - GERÇEK TARANABİLİR ISO/IEC 15417 CODE 128B SVG ÜRETECİ &
            SAF JS GERÇEK ZAMANLI WEBCAM / GÖRSEL CODE 128 ÇÖZÜCÜSÜ
   Sıfır dış bağımlılık. Windows PC (Chrome, Edge, Opera GX, Firefox), macOS,
   Android ve iOS tarayıcılarında BarcodeDetector API'sine ihtiyaç duymadan
   canlı kamera görüntüsünden veya fotoğraftan Code 128 barkod okur.
   ========================================================================== */
(function (globalScope) {
  "use strict";

  // ISO/IEC 15417 Code 128 sembol desen tablosu (0..105 = 11 modül, 106 Stop = 13 modül)
  const CODE128_PATTERNS = [
    "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
    "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
    "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
    "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
    "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
    "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
    "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
    "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
    "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
    "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
    "114131", "311141", "411131", "211412", "211214", "211232", "2331112"
  ];

  // Hızlı çözümleme için önceden ayrıştırılmış sayısal desen dizisi
  const CODE128_NUM_PATTERNS = CODE128_PATTERNS.map((p) => {
    const arr = new Uint8Array(p.length);
    for (let i = 0; i < p.length; i++) arr[i] = p.charCodeAt(i) - 48;
    return arr;
  });

  const START_CODE_A = 103;
  const START_CODE_B = 104;
  const START_CODE_C = 105;
  const STOP_CODE = 106;

  function sanitizeCode128B(rawText) {
    const str = String(rawText || "").trim();
    let clean = "";
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code >= 32 && code <= 126) clean += str[i];
    }
    return clean || "VL-00000";
  }

  function encodeCode128B(rawText) {
    const text = sanitizeCode128B(rawText);
    const values = [START_CODE_B];
    let checksum = START_CODE_B;

    for (let i = 0; i < text.length; i++) {
      const val = text.charCodeAt(i) - 32;
      values.push(val);
      checksum += val * (i + 1);
    }

    values.push(checksum % 103);
    values.push(STOP_CODE);

    const runs = [];
    for (let v = 0; v < values.length; v++) {
      const pattern = CODE128_PATTERNS[values[v]];
      for (let p = 0; p < pattern.length; p++) {
        runs.push({ isBar: p % 2 === 0, width: Number(pattern[p]) });
      }
    }

    return { text, values, runs };
  }

  function renderCode128Svg(rawText, options = {}) {
    const height = Number(options.height) > 0 ? Number(options.height) : 64;
    const quietZone = Number(options.quietZone) >= 0 ? Number(options.quietZone) : 12;
    const barColor = options.barColor || "#000000";
    const bgColor = options.bgColor || "#FFFFFF";
    const showText = Boolean(options.showText);

    const { text, runs } = encodeCode128B(rawText);
    const unit = 2;
    let x = quietZone * unit;
    const rects = [];

    for (let i = 0; i < runs.length; i++) {
      const run = runs[i];
      const w = run.width * unit;
      if (run.isBar) {
        rects.push(`<rect x="${x}" y="0" width="${w}" height="${height}" fill="${barColor}"/>`);
      }
      x += w;
    }

    const totalWidth = x + quietZone * unit;
    const labelHeight = showText ? 18 : 0;
    const totalHeight = height + labelHeight;
    const escapedText = text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

    const textEl = showText
      ? `<text x="${totalWidth / 2}" y="${height + 14}" text-anchor="middle" font-family="DM Mono, monospace" font-size="13" font-weight="600" letter-spacing="1.5" fill="${barColor}">${escapedText}</text>`
      : "";

    // 1D doğrusal barkodlarda preserveAspectRatio="none" tüm etiket genişliğini doldurarak her modülü 2-3+ px netliğinde çizer
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalWidth} ${totalHeight}" width="100%" height="100%" preserveAspectRatio="none" role="img" aria-label="Code 128 barkod: ${escapedText}"><rect x="0" y="0" width="${totalWidth}" height="${totalHeight}" fill="${bgColor}"/>${rects.join("")}${textEl}</svg>`;
  }

  function renderCode128Into(element, rawText, options = {}) {
    if (!element) return;
    element.innerHTML = renderCode128Svg(rawText, options);
  }

  /* ========================================================================
     GERÇEK ISO/IEC 18004 YÜKSEK HATA DÜZELTMELİ (ECC Q / %25 · 21x21 V1) QR KOD
     Alphanumeric mod sayesinde VL-XXXXXXXX kodları 21x21 büyük modüllere sığar:
     hem %25 hasar/parlama toleransı hem de düşük odaklı webcam'de üstün netlik.
     ======================================================================== */
  function renderQrSvg(rawText, options = {}) {
    const text = String(rawText || "").trim() || "VL-00000";
    const ecc = options.ecc || "Q"; // L (%7), M (%15), Q (%25 — V1 21x21 büyük blok), H (%30)
    const quietZone = Number(options.quietZone) >= 0 ? Number(options.quietZone) : 2;
    const fgColor = options.fgColor || "#000000";
    const bgColor = options.bgColor || "#FFFFFF";

    const qrFactory = globalScope.qrcode || (typeof require === "function" ? (() => {
      try { return require("../lib/qrcode/qrcode.js"); } catch { return null; }
    })() : null);

    if (typeof qrFactory !== "function") {
      return "";
    }

    const qr = qrFactory(0, ecc);
    const isQrAlphanumeric = /^[0-9A-Z $%*+\-.\/:]+$/.test(text);
    qr.addData(text, isQrAlphanumeric ? "Alphanumeric" : "Byte");
    qr.make();

    const count = qr.getModuleCount();
    const total = count + quietZone * 2;
    const pathParts = [];

    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) {
          pathParts.push(`M${c + quietZone} ${r + quietZone}h1v1h-1z`);
        }
      }
    }

    const escaped = text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="100%" height="100%" preserveAspectRatio="xMidYMid meet" role="img" aria-label="QR Kod (ECC ${ecc}): ${escaped}" shape-rendering="crispEdges"><rect x="0" y="0" width="${total}" height="${total}" fill="${bgColor}"/><path d="${pathParts.join("")}" fill="${fgColor}"/></svg>`;
  }

  function renderQrInto(element, rawText, options = {}) {
    if (!element) return;
    const svg = renderQrSvg(rawText, options);
    if (svg) element.innerHTML = svg;
  }

  /* ========================================================================
     SAF JAVASCRIPT GERÇEK ZAMANLI CODE 128 ÇÖZÜCÜSÜ (TÜM TARAYICILAR)
     ======================================================================== */
  function matchSymbol6(runs, offset) {
    const r0 = runs[offset];
    const r1 = runs[offset + 1];
    const r2 = runs[offset + 2];
    const r3 = runs[offset + 3];
    const r4 = runs[offset + 4];
    const r5 = runs[offset + 5];
    const total = r0 + r1 + r2 + r3 + r4 + r5;
    if (total < 6) return -1;

    const scale = 11 / total;
    const n0 = r0 * scale;
    const n1 = r1 * scale;
    const n2 = r2 * scale;
    const n3 = r3 * scale;
    const n4 = r4 * scale;
    const n5 = r5 * scale;

    let bestIdx = -1;
    let bestErr = 0.78;

    for (let i = 0; i < 106; i++) {
      const p = CODE128_NUM_PATTERNS[i];
      const d0 = Math.abs(n0 - p[0]);
      if (d0 > 0.64) continue;
      const d1 = Math.abs(n1 - p[1]);
      if (d1 > 0.64) continue;
      const d2 = Math.abs(n2 - p[2]);
      if (d2 > 0.64) continue;
      const d3 = Math.abs(n3 - p[3]);
      if (d3 > 0.64) continue;
      const d4 = Math.abs(n4 - p[4]);
      if (d4 > 0.64) continue;
      const d5 = Math.abs(n5 - p[5]);
      if (d5 > 0.64) continue;

      const err = d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3 + d4 * d4 + d5 * d5;
      if (err < bestErr) {
        bestErr = err;
        bestIdx = i;
      }
    }

    return bestIdx;
  }

  function isStopPattern7(runs, offset) {
    if (offset + 6 >= runs.length) return false;
    const p = CODE128_NUM_PATTERNS[STOP_CODE];
    let total = 0;
    for (let k = 0; k < 7; k++) total += runs[offset + k];
    if (total < 7) return false;

    const scale = 13 / total;
    let sqErr = 0;
    for (let k = 0; k < 7; k++) {
      const d = Math.abs(runs[offset + k] * scale - p[k]);
      if (d > 0.68) return false;
      sqErr += d * d;
    }
    return sqErr < 1.05;
  }

  function decodeCode128Values(values) {
    if (values.length < 3) return null;
    const startCode = values[0];
    if (startCode !== START_CODE_A && startCode !== START_CODE_B && startCode !== START_CODE_C) {
      return null;
    }

    const expectedCheck = values[values.length - 1];
    let sum = startCode;
    for (let i = 1; i < values.length - 1; i++) {
      sum += values[i] * i;
    }
    if (sum % 103 !== expectedCheck) return null;

    let mode = startCode === START_CODE_A ? "A" : startCode === START_CODE_C ? "C" : "B";
    let shiftNext = false;
    let out = "";

    for (let i = 1; i < values.length - 1; i++) {
      const val = values[i];
      const activeMode = shiftNext ? (mode === "A" ? "B" : "A") : mode;
      shiftNext = false;

      if (activeMode === "C") {
        if (val <= 99) {
          out += val < 10 ? `0${val}` : String(val);
        } else if (val === 100) {
          mode = "B";
        } else if (val === 101) {
          mode = "A";
        }
        continue;
      }

      if (val === 98) {
        shiftNext = true;
      } else if (val === 99) {
        mode = "C";
      } else if (val === 100) {
        mode = "B";
      } else if (val === 101) {
        mode = "A";
      } else if (val >= 0 && val <= 94) {
        if (activeMode === "B") {
          out += String.fromCharCode(val + 32);
        } else {
          // Code A: 0..63 -> ASCII 32..95
          if (val <= 63) out += String.fromCharCode(val + 32);
        }
      }
    }

    const trimmed = out.trim();
    return trimmed.length >= 3 ? trimmed : null;
  }

  function tryDecodeRunSequence(runs, startsWithBar) {
    // İlk siyah çizgi indeksi (bar = 0,2,4... eğer startsWithBar ise; yoksa 1,3,5...)
    const firstBar = startsWithBar ? 0 : 1;
    const minNeededRuns = 6 * 3 + 7; // Start + min 1 char + Check + Stop
    if (runs.length < minNeededRuns) return null;

    for (let i = firstBar; i <= runs.length - minNeededRuns; i += 2) {
      const startSym = matchSymbol6(runs, i);
      if (startSym !== START_CODE_A && startSym !== START_CODE_B && startSym !== START_CODE_C) {
        continue;
      }

      const startWidth = runs[i] + runs[i + 1] + runs[i + 2] + runs[i + 3] + runs[i + 4] + runs[i + 5];
      const unitWidth = startWidth / 11;

      // Sol sessiz bölge (quiet zone) kontrolü — ekran/kağıt kenarında esnek
      if (i > 0 && runs[i - 1] < unitWidth * 2.2) {
        continue;
      }

      const values = [startSym];
      let prevWidth = startWidth;
      let pos = i + 6;
      let foundStop = false;

      while (pos + 6 < runs.length && values.length < 48) {
        if (values.length >= 3 && isStopPattern7(runs, pos)) {
          const stopW = runs[pos] + runs[pos + 1] + runs[pos + 2] + runs[pos + 3] + runs[pos + 4] + runs[pos + 5] + runs[pos + 6];
          const expectedStopW = (prevWidth / 11) * 13;
          if (stopW >= expectedStopW * 0.62 && stopW <= expectedStopW * 1.48) {
            foundStop = true;
            break;
          }
        }

        if (pos + 5 >= runs.length) break;
        const symWidth = runs[pos] + runs[pos + 1] + runs[pos + 2] + runs[pos + 3] + runs[pos + 4] + runs[pos + 5];
        if (symWidth < prevWidth * 0.62 || symWidth > prevWidth * 1.48) {
          break;
        }

        const sym = matchSymbol6(runs, pos);
        if (sym < 0 || sym >= 103) break;

        values.push(sym);
        prevWidth = prevWidth * 0.5 + symWidth * 0.5;
        pos += 6;
      }

      if (foundStop) {
        const decoded = decodeCode128Values(values);
        if (decoded) return decoded;
      }
    }

    return null;
  }

  function extractRunsFromBinary(binary) {
    const runs = [];
    if (binary.length === 0) return { runs, startsWithBar: false };
    let current = binary[0];
    let len = 1;
    for (let x = 1; x < binary.length; x++) {
      if (binary[x] === current) {
        len++;
      } else {
        runs.push(len);
        current = binary[x];
        len = 1;
      }
    }
    runs.push(len);
    return { runs, startsWithBar: binary[0] === 1 };
  }

  function tryDecodeScanline(luma, width) {
    // Prefix sum ile hızlı lokal adaptif eşikleme
    const pref = new Float64Array(width + 1);
    let minL = 255;
    let maxL = 0;
    for (let x = 0; x < width; x++) {
      const v = luma[x];
      pref[x + 1] = pref[x] + v;
      if (v < minL) minL = v;
      if (v > maxL) maxL = v;
    }

    // Düşük kontrastlı boş kareyi atla
    if (maxL - minL < 22) return null;

    const hw = Math.max(12, Math.floor(width / 16));
    const bin = new Uint8Array(width);
    const modes = [
      { type: "adaptive", bias: 5 },
      { type: "adaptive", bias: -1 },
      { type: "global", thr: (minL + maxL) * 0.5 }
    ];

    for (let m = 0; m < modes.length; m++) {
      const mode = modes[m];
      if (mode.type === "adaptive") {
        for (let x = 0; x < width; x++) {
          const l = x > hw ? x - hw : 0;
          const r = x + hw + 1 < width ? x + hw + 1 : width;
          const localMean = (pref[r] - pref[l]) / (r - l);
          bin[x] = luma[x] < localMean - mode.bias ? 1 : 0;
        }
      } else {
        for (let x = 0; x < width; x++) {
          bin[x] = luma[x] < mode.thr ? 1 : 0;
        }
      }

      const { runs, startsWithBar } = extractRunsFromBinary(bin);
      const fwd = tryDecodeRunSequence(runs, startsWithBar);
      if (fwd) return fwd;

      // Ters çevrilmiş veya aynalı barkod desteği
      const revRuns = runs.slice().reverse();
      const endsWithBar = startsWithBar ? (runs.length % 2 === 1) : (runs.length % 2 === 0);
      const rev = tryDecodeRunSequence(revRuns, endsWithBar);
      if (rev) return rev;
    }

    return null;
  }

  function decodeCode128FromImageData(imageData) {
    if (!imageData || !imageData.data || imageData.width < 60 || imageData.height < 10) {
      return null;
    }
    const { data, width, height } = imageData;
    const luma = new Float32Array(width);

    // Kırmızı hizalama bandı etrafında 11 yatay tarama çizgisi (3 satır dikey ortalama ile gürültü azaltma)
    const rowFractions = [0.50, 0.46, 0.54, 0.42, 0.58, 0.38, 0.62, 0.33, 0.67, 0.27, 0.73];
    for (let f = 0; f < rowFractions.length; f++) {
      const cy = Math.max(1, Math.min(height - 2, Math.floor(height * rowFractions[f])));
      const rowPrev = (cy - 1) * width * 4;
      const rowCur = cy * width * 4;
      const rowNext = (cy + 1) * width * 4;

      for (let x = 0; x < width; x++) {
        const idx = x * 4;
        const l1 = 0.299 * data[rowPrev + idx] + 0.587 * data[rowPrev + idx + 1] + 0.114 * data[rowPrev + idx + 2];
        const l2 = 0.299 * data[rowCur + idx] + 0.587 * data[rowCur + idx + 1] + 0.114 * data[rowCur + idx + 2];
        const l3 = 0.299 * data[rowNext + idx] + 0.587 * data[rowNext + idx + 1] + 0.114 * data[rowNext + idx + 2];
        luma[x] = (l1 + l2 + l3) / 3;
      }

      const hit = tryDecodeScanline(luma, width);
      if (hit) return hit;
    }

    return null;
  }

  function decodeCode128FromCanvas(canvas) {
    if (!canvas || !canvas.width || !canvas.height) return null;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return decodeCode128FromImageData(imgData);
  }

  const api = {
    CODE128_PATTERNS,
    encodeCode128B,
    renderCode128Svg,
    renderCode128Into,
    renderQrSvg,
    renderQrInto,
    decodeCode128FromImageData,
    decodeCode128FromCanvas
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    globalScope.VeloBarcode = api;
  }
})(typeof window !== "undefined" ? window : globalThis);
