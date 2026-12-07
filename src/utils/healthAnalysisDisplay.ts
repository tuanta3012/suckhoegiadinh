export function removeScoreDisclaimer(value?: string): string | undefined {
  if (!value) return value;
  return value
    .replace(/(?:^|\s)Lưu ý\s+healthScore\b[^.!?\n]*(?:[.!?]|$)/gi, ' ')
    .replace(/Điểm tham khảo của ứng dụng,\s*không phải thang điểm y khoa đã thẩm định\.?/gi, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;!?])/g, '$1')
    .trim();
}
