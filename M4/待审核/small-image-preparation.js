"use strict";

(() => {
  const prepareStandardImage = globalThis.grabAssistantPrepareImage;
  function prepareAtNativeScale(image) {
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (width > 100 || height > 40) return prepareStandardImage(image);
    const source = document.createElement("canvas");
    source.width = width;
    source.height = height;
    const context = source.getContext("2d", { willReadFrequently: true });
    if (!context) throw Error("无法读取图片");
    context.fillStyle = "white";
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, width, height);
    const gray = new Uint8Array(width * height);
    const histogram = new Uint32Array(256);
    let total = 0;
    let darkest = 255;
    for (let i = 0; i < gray.length; i++) {
      const value = Math.round(pixels.data[i * 4] * 0.299 +
        pixels.data[i * 4 + 1] * 0.587 + pixels.data[i * 4 + 2] * 0.114);
      gray[i] = value;
      histogram[value]++;
      total += value;
      darkest = Math.min(darkest, value);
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

    // 连通区域保留小圆点，避免把 ÷ 的上下两点当作噪声删掉。
    const visited = new Uint8Array(gray.length);
    const components = [];
    const pending = [];
    for (let seed = 0; seed < gray.length; seed++) {
      if (visited[seed] || gray[seed] > threshold) continue;
      const box = { left: seed % width, right: seed % width,
        top: Math.floor(seed / width), bottom: Math.floor(seed / width), area: 0 };
      visited[seed] = 1;
      pending.push(seed);
      while (pending.length) {
        const index = pending.pop();
        const x = index % width;
        const y = Math.floor(index / width);
        box.left = Math.min(box.left, x);
        box.right = Math.max(box.right, x);
        box.top = Math.min(box.top, y);
        box.bottom = Math.max(box.bottom, y);
        box.area++;
        for (let yy = Math.max(0, y - 1); yy <= Math.min(height - 1, y + 1); yy++) {
          for (let xx = Math.max(0, x - 1); xx <= Math.min(width - 1, x + 1); xx++) {
            const next = yy * width + xx;
            if (!visited[next] && gray[next] <= threshold) {
              visited[next] = 1;
              pending.push(next);
            }
          }
        }
      }
      box.width = box.right - box.left + 1;
      box.height = box.bottom - box.top + 1;
      components.push(box);
    }
    const bars = components.filter(box => box.width >= 3 &&
      box.height <= box.width * 0.5 && box.area >= box.width * 0.65);
    // 干扰线可能把等号的一条横线切成两段，合并同一行的短横线。
    const fragments = [...bars];
    for (const first of fragments) {
      for (const second of fragments) {
        const gap = second.left - first.right - 1;
        if (gap < 1 || gap > 2 || second.top > first.bottom || first.top > second.bottom) continue;
        const box = { left: first.left, right: second.right,
          top: Math.min(first.top, second.top), bottom: Math.max(first.bottom, second.bottom),
          area: first.area + second.area };
        box.width = box.right - box.left + 1;
        box.height = box.bottom - box.top + 1;
        bars.push(box);
      }
    }
    const equalPairs = [];
    for (const upper of bars) {
      for (const lower of bars) {
        if (lower.top <= upper.bottom || lower.top - upper.bottom > upper.width ||
            Math.abs(upper.left - lower.left) > 2 || Math.abs(upper.right - lower.right) > 2) continue;
        const left = Math.min(upper.left, lower.left);
        if (left > width * 0.3) equalPairs.push({ left, upper, lower });
      }
    }
    const equals = equalPairs.length === 1 ? equalPairs[0] : null;
    const limit = equals ? equals.left : width;
    const expression = components.filter(box => box.right < limit);
    if (!expression.length) throw Error("没有检测到算式字符");

    const divisions = [];
    const divisionBars = new Set([...bars, ...components.filter(box =>
      box.width >= 3 && box.height <= box.width * 0.7 && box.area >= box.width * 0.65)]);
    for (const bar of [...divisionBars].filter(box => box.right < limit)) {
      const center = (bar.left + bar.right) / 2;
      const coreRows = [];
      const internal = { upper: [], lower: [] };
      for (let y = bar.top; y <= bar.bottom; y++) {
        const ink = [];
        for (let x = bar.left; x <= bar.right; x++) {
          if (gray[y * width + x] <= threshold) ink.push(x);
        }
        if (ink.length >= bar.width * 0.7) coreRows.push(y);
      }
      if (!coreRows.length) continue;
      const coreTop = coreRows[0];
      const coreBottom = coreRows.at(-1);
      // 小尺寸下圆点可能与横线斜向相接，仍分别检查点和横线。
      for (const [side, start, end] of [
        ["upper", bar.top, coreTop - 1], ["lower", coreBottom + 1, bar.bottom]
      ]) {
        for (let y = start; y <= end; y++) {
          for (let x = bar.left; x <= bar.right; x++) {
            if (gray[y * width + x] <= threshold) internal[side].push({x,y});
          }
        }
      }
      function attachedDot(points) {
        if (!points.length || points.some(point => Math.abs(point.x - center) > bar.width * 0.25)) return null;
        return { top: Math.min(...points.map(point => point.y)),
          bottom: Math.max(...points.map(point => point.y)) };
      }
      const dots = expression.filter(box => box !== bar && box.width <= bar.width * 0.7 &&
        box.height <= bar.width * 0.7 && Math.abs((box.left + box.right) / 2 - center) <= 1.5);
      const upper = dots.filter(box => box.bottom < coreTop && coreTop - box.bottom <= bar.width);
      const lower = dots.filter(box => box.top > coreBottom && box.top - coreBottom <= bar.width);
      const upperAttached = attachedDot(internal.upper);
      const lowerAttached = attachedDot(internal.lower);
      if (upperAttached) upper.push(upperAttached);
      if (lowerAttached) lower.push(lowerAttached);
      if (upper.length !== 1 || lower.length !== 1 || (upperAttached && lowerAttached)) continue;
      const top = upper[0].top;
      const bottom = lower[0].bottom;
      if (Math.abs((coreTop - upper[0].bottom) - (lower[0].top - coreBottom)) > 2) continue;
      if (!expression.some(box => box.right < bar.left && box.height >= (bottom - top + 1) * 0.6) ||
          !expression.some(box => box.left > bar.right && box.height >= (bottom - top + 1) * 0.6)) continue;
      divisions.push({ ...bar, top, bottom, height: bottom - top + 1 });
    }
    const division = divisions.length === 1 ? divisions[0] : null;
    const crosses = expression.filter(box => {
      if (division || box.width < 4 || box.height < 4 ||
          box.width < box.height * 0.5 || box.width > box.height * 1.5) return false;
      if (!expression.some(other => other.right < box.left && other.height >= box.height) ||
          !expression.some(other => other.left > box.right && other.height >= box.height)) return false;
      const arms = new Set();
      const rowCounts = [];
      let diagonal = 0;
      for (let y = box.top; y <= box.bottom; y++) {
        let count = 0;
        for (let x = box.left; x <= box.right; x++) {
          if (gray[y * width + x] > threshold) continue;
          count++;
          const u = (x - box.left) / (box.width - 1);
          const v = (y - box.top) / (box.height - 1);
          if (Math.min(Math.abs(u - v), Math.abs(u + v - 1)) <= 0.22) diagonal++;
          if (v <= 0.25 || v >= 0.75) {
            if (u <= 0.3) arms.add(v <= 0.25 ? "top-left" : "bottom-left");
            if (u >= 0.7) arms.add(v <= 0.25 ? "top-right" : "bottom-right");
          }
        }
        rowCounts.push(count);
      }
      const edgeRows = Math.max(rowCounts[0], rowCounts.at(-1));
      return arms.size === 4 && diagonal / box.area >= 0.8 &&
        edgeRows >= rowCounts[Math.floor(rowCounts.length / 2)];
    });
    const multiplication = crosses.length === 1 ? crosses[0] : null;
    // 加减号必须在两侧数字之间。除号圆点附近的横线不能当成减号。
    const linearSigns = expression.filter(box => {
      if (!equals || division || multiplication || box.width < 4) return false;
      const neighbors = expression.filter(other => other.height >= Math.max(5, box.height) &&
        (other.right < box.left || other.left > box.right));
      const before = neighbors.filter(other => other.right < box.left).sort((a, b) => b.right - a.right)[0];
      const after = neighbors.filter(other => other.left > box.right).sort((a, b) => a.left - b.left)[0];
      if (!before || !after) return false;
      const digitTop = Math.max(before.top, after.top);
      const digitBottom = Math.min(before.bottom, after.bottom);
      const centerY = (box.top + box.bottom) / 2;
      if (digitBottom - digitTop < 4 || centerY < digitTop + (digitBottom - digitTop) * 0.25 ||
          centerY > digitTop + (digitBottom - digitTop) * 0.75) return false;
      const centerX = (box.left + box.right) / 2;
      if (expression.some(other => other !== box && other.width <= box.width * 0.7 &&
          other.height <= box.width * 0.7 && Math.abs((other.left + other.right) / 2 - centerX) <= 2 &&
          ((other.bottom < box.top && box.top - other.bottom <= box.width) ||
           (other.top > box.bottom && other.top - box.bottom <= box.width)))) return false;
      if (box.height <= box.width * 0.45 && box.area >= box.width * box.height * 0.75) {
        box.operator = "-";
        return true;
      }
      if (box.height < 5 || box.width < box.height * 0.6 || box.width > box.height * 1.7) return false;
      const rows = new Uint16Array(box.height);
      const columns = new Uint16Array(box.width);
      for (let y = box.top; y <= box.bottom; y++) {
        for (let x = box.left; x <= box.right; x++) {
          if (gray[y * width + x] <= threshold) { rows[y - box.top]++; columns[x - box.left]++; }
        }
      }
      const horizontal = [...rows].map((n, i) => n >= box.width * 0.75 ? i : -1).filter(i => i >= 0);
      const vertical = [...columns].map((n, i) => n >= box.height * 0.75 ? i : -1).filter(i => i >= 0);
      if (!horizontal.length || !vertical.length) return false;
      const midY = (horizontal[0] + horizontal.at(-1)) / 2;
      const midX = (vertical[0] + vertical.at(-1)) / 2;
      if (Math.abs(midY / (box.height - 1) - 0.5) > 0.2 ||
          Math.abs(midX / (box.width - 1) - 0.5) > 0.2) return false;
      const crossArea = horizontal.reduce((sum, y) => sum + rows[y], 0) +
        vertical.reduce((sum, x) => sum + columns[x], 0) - horizontal.length * vertical.length;
      if (crossArea / box.area < 0.85) return false;
      box.operator = "+";
      return true;
    });
    const linearSign = linearSigns.length === 1 ? linearSigns[0] : null;
    const symbol = division || multiplication;
    const left = Math.min(...expression.map(box => box.left));
    const right = equals ? Math.max(...expression.map(box => box.right)) + 1 : width;
    const top = Math.min(...expression.map(box => box.top));
    const bottom = Math.max(...expression.map(box => box.bottom)) + 1;
    const cropWidth = right - left;
    const cropHeight = bottom - top;
    const scale = Math.max(2, Math.min(5, 42 / cropHeight));
    const padding = 12;
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(cropWidth * scale) + padding * 2;
    canvas.height = Math.ceil(cropHeight * scale) + padding * 2;
    const output = canvas.getContext("2d");
    if (!output) throw Error("无法处理图片");
    output.fillStyle = "white";
    output.fillRect(0, 0, canvas.width, canvas.height);
    const range = Math.max(1, 255 - darkest);
    for (let i = 0; i < gray.length; i++) {
      const value = Math.round((gray[i] - darkest) * 255 / range);
      pixels.data[i * 4] = pixels.data[i * 4 + 1] = pixels.data[i * 4 + 2] = value;
    }
    context.putImageData(pixels, 0, 0);
    output.drawImage(source, left, top, cropWidth, cropHeight,
      padding, padding, cropWidth * scale, cropHeight * scale);
    if (symbol) {
      // 将确认的乘除号规范成易读的分隔符，用 operator 保留真实运算。
      const x = padding + (symbol.left - left) * scale;
      const y = padding + (symbol.top - top) * scale;
      const w = symbol.width * scale;
      const h = symbol.height * scale;
      output.fillStyle = "white";
      output.fillRect(x - scale, y - scale, w + scale * 2, h + scale * 2);
      if (multiplication) {
        output.fillStyle = "black";
        output.font = "bold " + Math.round(h * 1.6) + "px Arial";
        output.textAlign = "center";
        output.textBaseline = "middle";
        output.fillText("*", x + w / 2, y + h * 0.75, w);
      } else {
        output.strokeStyle = "black";
        output.lineWidth = Math.max(2, h * 0.12);
        output.beginPath();
        output.moveTo(x, y + h / 2);
        output.lineTo(x + w, y + h / 2);
        output.moveTo(x + w / 2, y);
        output.lineTo(x + w / 2, y + h);
        output.stroke();
      }
    }
    return { image: canvas.toDataURL("image/png"),
      operator: division ? "/" : multiplication ? "*" : linearSign ? linearSign.operator : null, isolatedExpression: Boolean(equals) };
  };
  function attachDigitProof(prepared, image) {
    const width = image.naturalWidth || image.width, height = image.naturalHeight || image.height;
    if (!prepared.operandDigits && !["*", "/"].includes(prepared.operator) && width <= 100 && height <= 40) {
      const proof = prepareStandardImage(image, { proofOnly: true });
      if (proof.operandDigits) prepared.operandDigits = proof.operandDigits;
    }
    return prepared;
  }
  // 保留大图已分离算式、小图已确认运算符的路径；其余图片回退预处理，不增加 OCR 次数。
  globalThis.grabAssistantPrepareImage = function (image) {
    const prepared = attachDigitProof(prepareAtNativeScale(image), image);
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if ((prepared.isolatedExpression && (prepared.operator || width > 100 || height > 40)) ||
        (width <= 75 && height <= 30)) return prepared;
    const ratio = Math.min(75 / width, 30 / height);
    const resized = document.createElement("canvas");
    resized.width = Math.max(1, Math.round(width * ratio));
    resized.height = Math.max(1, Math.round(height * ratio));
    const context = resized.getContext("2d");
    if (!context) throw Error("无法缩放题目图片");
    context.fillStyle = "white";
    context.fillRect(0, 0, resized.width, resized.height);
    context.drawImage(image, 0, 0, resized.width, resized.height);
    return attachDigitProof(prepareAtNativeScale(resized), resized);
  };

  // 复核变体：改走标准路径，硬二值化，并把 Otsu 阈值调低 70，让笔画分割与首轮不同。
  // 阈值调低后 ÷ 的上下两点更容易连成可识别的形状，这是首轮把 ÷ 读成 + 的主要补救手段。
  // 缩放与首轮相同（2 倍），两轮耗时接近，且图片更小、传输更快。
  globalThis.grabAssistantPrepareImageVariant = function (image) {
    return globalThis.grabAssistantPrepareStandard(image, {
      scale: 2,
      binarize: true,
      thresholdShift: -70
    });
  };
})();
