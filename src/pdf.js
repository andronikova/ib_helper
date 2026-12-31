// Достаёт из PDF текст с координатами. pdfjs передаётся снаружи, чтобы код работал и в браузере, и в тестах.
export async function readPdf(pdfjs, data, onPassword) {
  const task = pdfjs.getDocument({ data, isEvalSupported: false, useSystemFonts: false, disableFontFace: true, verbosity: 0 });
  if (onPassword) task.onPassword = onPassword;
  const doc = await task.promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const { items } = await page.getTextContent();
    pages.push({
      width: vp.width,
      items: items.filter((i) => i.str).map((i) => {
        const m = pdfjs.Util.transform(vp.transform, i.transform);
        return { str: i.str, x: m[4], y: m[5], w: i.width, h: Math.hypot(m[2], m[3]) };
      }),
    });
    page.cleanup();
  }
  await task.destroy();
  return pages;
}
