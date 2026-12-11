"use strict";

// 只接受完整的两数算术式，识别结果不会作为 JavaScript 执行。
globalThis.grabAssistantArithmetic = function (text, imageOperator = null, operandDigits = null) {
  const normalized = String(text).normalize("NFKC").replace(/\uFE0F/g, "")
    .replace(/[−–—﹣]/g, "-")
    .replace(/[✕✖⋅·]/g, "*")
    .replace(/[➗∕⁄]/g, "/")
    .replace(/\s/g, "");
  // 已从图形确认乘号时，容纳同一符号被 OCR 拆成 +* 或 ** 的情况。
  let expression = imageOperator === "*" ? normalized.replace(/([+*])\*(?=\d)/, "*") : normalized;
  // 只有图片已确认加减号时才合并重复符号，不猜测操作数或运算类型。
  if (imageOperator === "+" || imageOperator === "-") {
    expression = expression.replace(/^(\d{1,4})[+\-]{2,3}(?=\d)/,
      (_, left) => left + imageOperator);
  }
  // 只在等号右侧容纳 ?2、2?、?- 等两字符问号误读，操作数不作删改。
  const match = expression.match(/^(\d{1,4})([+\-xX×*÷/])(\d{1,4})(?:=(?:[?7]{0,2}|\?[0-9+\-xX×*÷\/]|[0-9+\-xX×*÷\/]\?)|\?{1,2})?$/);
  if (!match) return null;
  if (Array.isArray(operandDigits) && operandDigits.length === 2 && operandDigits.every(n => Number.isInteger(n) && n >= 1 && n <= 4) &&
      (match[1].length !== operandDigits[0] || match[3].length !== operandDigits[1])) return null;
  const left = Number(match[1]);
  const right = Number(match[3]);
  let operator = match[2];
  if ((imageOperator === "+" || imageOperator === "-") && operator !== imageOperator) return null;
  if (imageOperator === "/") {
    if (operator !== "+" && operator !== "/" && operator !== "÷") return null;
    operator = "/";
  }
  if (imageOperator === "*") {
    if (!["+", "x", "X", "×", "*"].includes(operator)) return null;
    operator = "*";
  }
  let answer;
  switch (operator) {
    case "+": answer = left + right; break;
    case "-": answer = left - right; break;
    case "x": case "X": case "×": case "*": answer = left * right; break;
    case "/": case "÷": answer = right === 0 ? NaN : left / right; break;
  }
  return Number.isSafeInteger(answer) && Math.abs(answer) <= 9999999 ? String(answer) : null;
};
