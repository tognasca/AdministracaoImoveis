const words = text => String(text ?? '').normalize('NFD').replace(/\p{M}/gu,'')
  .toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(' ') ?? '';
const contains = (text, phrase) => phrase && (' '+text+' ').includes(' '+phrase+' ');

function findAnchor(row, text) {
  const code = words(row.data.code);
  const title = words(row.data.title);
  const matchingCode = code.length >= 2 ? text.filter(item => contains(item.normalized,code)) : [];
  if (matchingCode.length === 1) return matchingCode[0];
  const matchingTitle = title.length >= 6 ? text.filter(item => contains(item.normalized,title)) : [];
  return matchingTitle.length === 1 ? matchingTitle[0] : null;
}

function distance(image, anchor) {
  const x = Math.max(0, image.left-anchor.left-anchor.width, anchor.left-image.left-image.width);
  const y = Math.max(0, image.top-anchor.top-anchor.height, anchor.top-image.top-image.height);
  return Math.hypot(x,y);
}

export function suggestPdfPhotos(images, layouts, rows) {
  const pageText = new Map((layouts ?? []).map(layout => [layout.page,layout.text.map(item =>
    ({...item,normalized:words(item.text)}))]));
  const byPage = new Map();
  for (const row of rows) {
    if (!row.page) continue;
    const candidates = byPage.get(row.page) ?? [];
    const anchor = findAnchor(row,pageText.get(row.page) ?? []);
    candidates.push({row,anchor});
    byPage.set(row.page,candidates);
  }
  return images.map(image => {
    const candidates = byPage.get(image.page) ?? [];
    if (candidates.length === 1)
      return {image, row:candidates[0].row, evidence:'Único imóvel identificado na página'};
    if (!image.bounds || candidates.length < 2 || candidates.some(candidate => !candidate.anchor))
      return {image};
    const ranked = candidates.map(candidate => ({...candidate, score:distance(image.bounds,candidate.anchor.bounds)}))
      .sort((a,b) => a.score-b.score);
    const [first,second] = ranked;
    if (first.score > 0.18 || second.score-first.score < 0.04) return {image};
    return {image, row:first.row, evidence:'Próxima de “'+first.anchor.text+'” no PDF'};
  });
}
