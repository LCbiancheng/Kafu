"use strict";

// 把算术题图片裁出算式并放大成适合单行识别的图。
// options.scale：放大倍数，默认 2。实测大图路径 3 倍降到 2 倍，识别快约三成，正确数不降。
// options.binarize：改用硬二值化（复核轮用）。
// options.thresholdShift：在 Otsu 阈值上偏移，让复核轮的笔画分割与首轮不同。
function prepareStandard(image, options = {}) {
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  const source = document.createElement("canvas");
  source.width = width;
  source.height = height;
  const context = source.getContext("2d", { willReadFrequently: true });
  if (!context) throw Error("无法读取图片");
  context.fillStyle = "white";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0);
  const pixels = context.getImageData(0, 0, width, height);
  const histogram = new Uint32Array(256);
  const gray = new Uint8Array(width * height);
  let total = 0;
  for (let i = 0; i < gray.length; i++) {
    gray[i] = Math.round(pixels.data[i * 4] * 0.299 +
      pixels.data[i * 4 + 1] * 0.587 + pixels.data[i * 4 + 2] * 0.114);
    histogram[gray[i]]++;
    total += gray[i];
  }
  let count = 0;
  let sum = 0;
  let bestVariance = -1;
  let threshold = 0;
  for (let level = 0; level < 255; level++) {
    count += histogram[level];
    sum += histogram[level] * level;
    if (count === 0 || count === gray.length) continue;
    const difference = sum / count - (total - sum) / (gray.length - count);
    const variance = count * (gray.length - count) * difference * difference;
    if (variance > bestVariance) {
      bestVariance = variance;
      threshold = level;
    }
  }
  // 复核时偏移阈值：粘连的笔画会被拆开，缺失的细点会被补上，等于换一种分割结果。
  const inkLimit = options.thresholdShift
    ? Math.max(0, Math.min(254, threshold + options.thresholdShift))
    : threshold;
  const groups = [];
  let group = null;
  for (let x = 0; x < width; x++) {
    let top = height;
    let bottom = -1;
    for (let y = 0; y < height; y++) {
      if (gray[y * width + x] <= inkLimit) {
        top = Math.min(top, y);
        bottom = y;
      }
    }
    if (bottom >= 0) {
      if (!group) group = { left: x, right: x, top, bottom };
      group.right = x;
      group.top = Math.min(group.top, top);
      group.bottom = Math.max(group.bottom, bottom);
    } else if (group) {
      groups.push(group);
      group = null;
    }
  }
  if (group) groups.push(group);

  function geometry(box) {
    const rows = [];
    const boxWidth = box.right - box.left + 1;
    let bands = 0;
    let ink = 0;
    let inBand = false;
    for (let y = box.top; y <= box.bottom; y++) {
      let row = 0;
      for (let x = box.left; x <= box.right; x++) {
        if (gray[y * width + x] <= inkLimit) {
          row++;
        }
      }
      if (row && !inBand) bands++;
      inBand = row > 0;
      rows.push(row);
      ink += row;
    }
    return { rows, bands, ink, width: boxWidth, height: rows.length };
  }

  const equals = groups.findIndex(box => {
    const g = geometry(box);
    return g.bands === 2 && g.width >= g.height * 0.8 &&
      g.ink >= g.width * 2 && Math.min(...g.rows.filter(Boolean)) >= g.width * 0.65;
  });
  const expressionGroups = equals >= 0 ? groups.slice(0, equals) : groups;
  const operators = [];
  for (let index = 1; index < expressionGroups.length - 1; index++) {
    const box = expressionGroups[index];
    const g = geometry(box);
    if (g.bands === 3 && g.width >= g.height * 0.5) {
      operators.push({ box, operator: "/" });
    }
  }
  // 只有三段除号特征明确且两边有字符时，才提供除号信息。
  const identified = operators.length === 1 ? operators[0] : null;
  // 仅在等号与唯一的加减号形状都明确时，提供数字位数校验；不推测数字内容。
  let operandDigits = null;
  if (equals >= 0) {
    const signs = [];
    for (let index = 1; index < expressionGroups.length - 1; index++) {
      const box = expressionGroups[index], g = geometry(box);
      if (g.bands !== 1 || g.width < 3) continue;
      let shape = g.height <= g.width * 0.45 && g.ink >= g.width * g.height * 0.7;
      if (!shape && g.height >= 5 && g.width >= g.height * 0.6 && g.width <= g.height * 1.7) {
        const rows = g.rows.map((n, i) => n >= g.width * 0.75 ? i : -1).filter(i => i >= 0);
        const columns = [];
        for (let x = box.left; x <= box.right; x++) {
          let n = 0;
          for (let y = box.top; y <= box.bottom; y++) if (gray[y * width + x] <= inkLimit) n++;
          if (n >= g.height * 0.75) columns.push(x - box.left);
        }
        if (rows.length && columns.length) {
          const cy = (rows[0] + rows.at(-1)) / 2 / (g.height - 1);
          const cx = (columns[0] + columns.at(-1)) / 2 / (g.width - 1);
          shape = Math.abs(cy - 0.5) <= 0.18 && Math.abs(cx - 0.5) <= 0.18;
        }
      }
      if (shape) signs.push(index);
    }
    if (signs.length === 1 && !identified) {
      const index = signs[0], digits = expressionGroups.filter((_, i) => i !== index);
      const maxHeight = Math.max(...digits.map(box => geometry(box).height));
      const centers = digits.map(box => (box.top + box.bottom) / 2);
      const clear = digits.every(box => {
        const g = geometry(box);
        return g.height >= maxHeight * 0.8 && g.width <= g.height * 1.1 && g.ink >= g.width * g.height * 0.1;
      }) && Math.max(...centers) - Math.min(...centers) <= maxHeight * 0.2;
      if (clear && index <= 4 && expressionGroups.length - index - 1 <= 4) operandDigits = [index, expressionGroups.length - index - 1];
    }
  }
  if (options?.proofOnly) return { operandDigits };
  const last = expressionGroups.at(-1);
  const cropRight = equals >= 0 && last ? last.right + 1 : width;
  const cropLeft = expressionGroups[0]?.left ?? 0;
  const cropTop = expressionGroups.length ? Math.min(...expressionGroups.map(box => box.top)) : 0;
  const cropBottom = expressionGroups.length ? Math.max(...expressionGroups.map(box => box.bottom)) + 1 : height;
  const cropWidth = cropRight - cropLeft;
  const cropHeight = cropBottom - cropTop;
  const scale = options.scale || 2;
  const padding = 12;
  const canvas = document.createElement("canvas");
  canvas.width = cropWidth * scale + padding * 2;
  canvas.height = cropHeight * scale + padding * 2;
  const output = canvas.getContext("2d");
  output.fillStyle = "white";
  output.fillRect(0, 0, canvas.width, canvas.height);
  if (options.binarize) {
    // 复核图：直接按阈值二值化，边缘更硬，适合首轮被干扰线或底色带偏的情况。
    for (let i = 0; i < gray.length; i++) {
      const value = gray[i] <= inkLimit ? 0 : 255;
      pixels.data[i * 4] = pixels.data[i * 4 + 1] = pixels.data[i * 4 + 2] = value;
    }
  } else {
    // 拉伸字符对比度，同时保留灰度边缘。
    let black = 255;
    for (let i = 0; i < gray.length; i++) if (gray[i] < black) black = gray[i];
    const white = Math.max(black + 1, 255);
    for (let i = 0; i < gray.length; i++) {
      const value = Math.max(0, Math.min(255, Math.round((gray[i] - black) * 255 / (white - black))));
      pixels.data[i * 4] = pixels.data[i * 4 + 1] = pixels.data[i * 4 + 2] = value;
    }
  }
  context.putImageData(pixels, 0, 0);
  output.drawImage(source, cropLeft, cropTop, cropWidth, cropHeight, padding, padding, cropWidth * scale, cropHeight * scale);
  // 英文模型易把 ÷ 读成 +。统一画成 + 供单次识别数字，用 operator 保留除法含义。
  if (identified?.operator === "/") {
    const box = identified.box;
    const x = padding + (box.left - cropLeft) * scale;
    const y = padding + (box.top - cropTop) * scale;
    const w = (box.right - box.left + 1) * scale;
    const h = (box.bottom - box.top + 1) * scale;
    output.fillStyle = "white";
    output.fillRect(x - scale, y - scale, w + scale * 2, h + scale * 2);
    output.strokeStyle = "black";
    output.lineWidth = Math.max(2, h * 0.12);
    output.beginPath();
    output.moveTo(x, y + h / 2);
    output.lineTo(x + w, y + h / 2);
    output.moveTo(x + w / 2, y);
    output.lineTo(x + w / 2, y + h);
    output.stroke();
  }
  return { image: canvas.toDataURL("image/png"), operator: identified?.operator === "/" ? "/" : null, isolatedExpression: equals >= 0 && expressionGroups.length >= 3, operandDigits };
}

globalThis.grabAssistantPrepareImage = function (image, options = {}) {
  return prepareStandard(image, options);
};

// 供复核流程按需组合参数（缩放、硬二值化、阈值偏移）。
globalThis.grabAssistantPrepareStandard = prepareStandard;
