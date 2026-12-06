"use strict";

globalThis.grabAssistantPrepareImage = function (image) {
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
  const groups = [];
  let group = null;
  for (let x = 0; x < width; x++) {
    let top = height;
    let bottom = -1;
    for (let y = 0; y < height; y++) {
      if (gray[y * width + x] <= threshold) {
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
        if (gray[y * width + x] <= threshold) {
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
  const last = expressionGroups.at(-1);
  const cropRight = equals >= 0 && last ? last.right + 1 : width;
  const cropLeft = expressionGroups[0]?.left ?? 0;
  const cropTop = expressionGroups.length ? Math.min(...expressionGroups.map(box => box.top)) : 0;
  const cropBottom = expressionGroups.length ? Math.max(...expressionGroups.map(box => box.bottom)) + 1 : height;
  const cropWidth = cropRight - cropLeft;
  const cropHeight = cropBottom - cropTop;
  const scale = 3;
  const padding = 12;
  const canvas = document.createElement("canvas");
  canvas.width = cropWidth * scale + padding * 2;
  canvas.height = cropHeight * scale + padding * 2;
  const output = canvas.getContext("2d");
  output.fillStyle = "white";
  output.fillRect(0, 0, canvas.width, canvas.height);
  // 拉伸字符对比度，同时保留灰度边缘。
  const black = gray.reduce((a, b) => Math.min(a, b), 255);
  const white = Math.max(black + 1, 255);
  for (let i = 0; i < gray.length; i++) {
    const value = Math.max(0, Math.min(255, Math.round((gray[i] - black) * 255 / (white - black))));
    pixels.data[i * 4] = pixels.data[i * 4 + 1] = pixels.data[i * 4 + 2] = value;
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
  return { image: canvas.toDataURL("image/png"), operator: identified?.operator === "/" ? "/" : null, isolatedExpression: equals >= 0 && expressionGroups.length >= 3 };
};
