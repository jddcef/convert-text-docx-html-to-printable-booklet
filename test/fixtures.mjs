import { zipSync, strToU8 } from 'fflate';

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');

const words = 'grace peace mercy river mountain shepherd kingdom gather morning evening bread water light people promise covenant faithful journey neighbour gentle wisdom courage'.split(' ');
// Predictable filler text, so failures can be repeated.
export function prose(n, seed = 1) {
  let s = seed;
  const out = [];
  for (let i = 0; i < n; i++) {
    s = (s * 48271) % 2147483647;
    out.push(words[s % words.length]);
  }
  out[0] = out[0][0].toUpperCase() + out[0].slice(1);
  return `${out.join(' ')}.`;
}

const run = (text, props = '') => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (inner, props = '') => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${inner}</w:p>`;
const cell = (text) => `<w:tc><w:tcPr><w:tcW w="3000" w:type="dxa"/></w:tcPr>${para(run(text))}</w:tc>`;
const list = (id, lvl = 0) => `<w:numPr><w:ilvl w:val="${lvl}"/><w:numId w:val="${id}"/></w:numPr>`;

export function docx({ paragraphs = 14, section = '' } = {}) {
  const body = [
    para(run('Sunday Reflection'), '<w:pStyle w:val="Heading1"/>'),
    para(run('A centred line', '<w:i/>'), '<w:jc w:val="center"/>'),
    para(run('The kingdom is like a net (Matthew 13:47-50), and ') + run('bold words', '<w:b/>') + run(' follow it') + '<w:r><w:footnoteReference w:id="2"/></w:r>' + run('.')),
    ...Array.from({ length: paragraphs }, (_, i) => para(run(prose(60 + ((i * 13) % 50), i + 2)), '<w:jc w:val="both"/>')),
    para(run('First point'), list(1)),
    para(run('Nested point'), list(1, 1)),
    para(run('Second point'), list(1)),
    para('<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HIDDENCODE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + run('fieldresult') + '<w:r><w:fldChar w:fldCharType="end"/></w:r><w:del><w:r><w:delText>DELETEDTEXT</w:delText></w:r></w:del>'),
    `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="6000"/></w:tblGrid>${Array.from({ length: 6 }, (_, i) => `<w:tr>${cell(`Row${i}`)}${cell(prose(12, i + 50))}</w:tr>`).join('')}</w:tbl>`,
    para(`<w:r><w:drawing><wp:inline><wp:extent cx="1270000" cy="635000"/><a:graphic><a:graphicData><a:blip r:embed="rId9"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`),
    para(run('Closing words. Ke a leboga, š and ê are kept, as are Ἐν ἀρχῇ and שלום.')),
  ].join('');
  const x = (s) => strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${s}`);
  return zipSync({
    '_rels/.rels': x(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`),
    'word/_rels/document.xml.rels': x(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${REL}/numbering" Target="numbering.xml"/><Relationship Id="rId3" Type="${REL}/footnotes" Target="footnotes.xml"/><Relationship Id="rId9" Type="${REL}/image" Target="media/image1.png"/></Relationships>`),
    'word/document.xml': x(`<w:document ${W}><w:body>${body}<w:sectPr>${section}</w:sectPr></w:body></w:document>`),
    'word/styles.xml': x(`<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style><w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders><w:top w:val="single"/></w:tblBorders></w:tblPr></w:style></w:styles>`),
    'word/numbering.xml': x(`<w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2)"/><w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`),
    'word/footnotes.xml': x(`<w:footnotes ${W}><w:footnote w:id="2">${para(run('A note about nets.'))}</w:footnote></w:footnotes>`),
    'word/media/image1.png': new Uint8Array(PNG),
  });
}
