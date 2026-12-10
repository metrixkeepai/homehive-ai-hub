import { strToU8, zipSync } from "fflate";
import { escapeHtml } from "./finops";
export function saveWord(html: string) {
  const dom = new DOMParser().parseFromString(html, "text/html");
  const paragraphs = Array.from(dom.querySelectorAll("h1,h2,p,div"))
    .map((node) => {
      const heading = node.tagName.startsWith("H");
      const text =
        node instanceof HTMLDivElement
          ? "━".repeat(Math.round(parseFloat(node.style.width) * 0.35))
          : node.textContent || "";
      const clean = Array.from(text)
        .filter((c) => c.codePointAt(0)! >= 32 && !["\uffff", "\ufffe"].includes(c))
        .join("");
      return (
        "<w:p><w:r><w:rPr>" +
        (heading ? '<w:b/><w:color w:val="303979"/><w:sz w:val="32"/>' : "") +
        "</w:rPr><w:t>" +
        escapeHtml(clean) +
        "</w:t></w:r></w:p>"
      );
    })
    .join("");
  const data = zipSync({
    "[Content_Types].xml": strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ),
    "_rels/.rels": strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="doc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    "word/document.xml": strToU8(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
        paragraphs +
        "</w:body></w:document>",
    ),
  });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([new Uint8Array(data)], {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
  );
  a.download = "matrixkeep-financial-passport.docx";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
