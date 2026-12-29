// Reading resumes that are pictures.
//
// Some resume PDFs have no text at all: the whole page is one image (a scan,
// a photo, or "export as image" from Word/Acrobat/Canva). pdf.js-extract then
// returns nothing, and the interviewer used to make up a resume instead.
// For those, the page images are read with OCR (tesseract.js, English data
// bundled in node_modules - no network needed, ~5-10 s per page).
//
// Only JPEG page images are handled (by far the most common for scans and
// image exports). The OCR text is cached next to the PDF as <file>.ocr.txt,
// so it's done once (at upload), not again when the interview starts.
const fs = require("fs");

const MAX_IMAGES = 4; // pages; a resume longer than this is very unusual
const OCR_TIMEOUT_MS = 60000;

// The JPEG images inside a PDF (image XObjects with /DCTDecode), in order.
function jpegsInPdf(buf) {
    const s = buf.toString("latin1");
    const images = [];
    const re = /<<((?:(?!>>\s*stream)[\s\S]){0,4000}?)>>\s*stream\r?\n/g;
    let m;
    while ((m = re.exec(s)) && images.length < MAX_IMAGES) {
        const dict = m[1];
        if (!/\/DCTDecode/.test(dict) || !/\/Subtype\s*\/Image/.test(dict)) continue;
        const width = Number((dict.match(/\/Width\s+(\d+)/) || [])[1] || 0);
        if (width && width < 400) continue; // logos and icons, not pages
        const start = re.lastIndex;
        const end = s.indexOf("endstream", start);
        if (end < 0) continue;
        let data = buf.subarray(start, end);
        const eoi = data.lastIndexOf(Buffer.from([0xff, 0xd9]));
        if (eoi > 0) data = data.subarray(0, eoi + 2);
        if (data[0] === 0xff && data[1] === 0xd8) images.push(Buffer.from(data));
    }
    return images;
}

async function ocrImages(images) {
    const { createWorker } = require("tesseract.js");
    const eng = require("@tesseract.js-data/eng");
    const worker = await createWorker("eng", 1, { langPath: eng.langPath, gzip: eng.gzip, cacheMethod: "none" });
    try {
        const texts = [];
        for (const image of images) {
            const { data } = await worker.recognize(image);
            texts.push(data.text || "");
        }
        return texts.join("\n").replace(/[ \t]+/g, " ").trim();
    } finally {
        await worker.terminate().catch(() => {});
    }
}

// Text read from the images in the PDF at `pdfPath` ("" if there are none or
// OCR fails). Cached in <pdfPath>.ocr.txt.
async function ocrPdf(pdfPath) {
    const cachePath = `${pdfPath}.ocr.txt`;
    try {
        if (fs.existsSync(cachePath)) return fs.readFileSync(cachePath, "utf8");
    } catch { /* read it again */ }

    const images = jpegsInPdf(fs.readFileSync(pdfPath));
    if (!images.length) return "";
    const started = Date.now();
    let timer;
    try {
        const text = await Promise.race([
            ocrImages(images),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`OCR took over ${OCR_TIMEOUT_MS / 1000} s`)), OCR_TIMEOUT_MS); }),
        ]);
        console.log(`OCR read ${images.length} image(s) of ${pdfPath.split(/[\\/]/).pop()} in ${Date.now() - started} ms`);
        try { fs.writeFileSync(cachePath, text); } catch { /* cache only */ }
        return text;
    } catch (err) {
        console.warn("Resume OCR failed:", err.message);
        return "";
    } finally {
        clearTimeout(timer);
    }
}

module.exports = { ocrPdf, jpegsInPdf };
