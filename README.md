# convert-text-docx-html-to-printable-booklet

Take a Word document, text or HTML and fit it onto a whole number of pages, or into a printable folded booklet. The tool adjusts margins, font size and spacing to find the biggest font for the number of pages available, so that space isn't wasted and words are readable.

It is a single web page. **Your document never leaves your device**: everything happens in the browser, and the page's security policy blocks it from making any network requests. It also works offline.

## Using it

Open `docs/index.html` in a browser on a computer or phone. Open a `.docx`, `.txt` or `.html` file, or paste text. Under "Save as", choose ordinary pages or a folded booklet. Ordinary pages can be the same size as the document, when it says what size it is, or A4, A5, A3 or US Letter. Pick the number of pages, or sheets for a booklet, then open the PDF to print it, or download it.

The PDF is what has been fitted, so print that. Every word is placed by the tool itself using fonts built into the PDF, so the result does not change between computers, browsers or printers.

## How it makes a document fit

The methods are in three levels. Only the first is on by default.

### 1. Layout only

The words and paragraphs stay as they are.

- Find the largest font size that fits, by testing real layouts instead of estimating.
- Use narrower margins, line spacing and gaps between paragraphs, down to limits you can set. Any space left over goes back into spacing and margins.
- Shrink references, such as "Matthew 23" or a web address, only where that saves a line.

### 2. Changes paragraphs (optional)

No words are lost, but the paragraph structure changes.

- Join short paragraphs. When a paragraph is only a few words, and the last line of the paragraph before it has enough blank space, it is tacked on there after a small gap. This saves about two lines each time. Headings and lists are left alone, and nothing is joined if it would not make the text bigger.

### 3. Removes content (optional)

- Remove Bible references.
- Remove web addresses.

Everything found is listed, so you can choose what goes. A reference that is part of a sentence, as in "In John 3:16 we read", is kept unless you tick it, because removing it would break the sentence.

## Keeping paragraphs whole

Tick "Don't split paragraphs across pages" to have each paragraph stay on one page. In a booklet, a paragraph may still run between two pages that face each other when it is open, such as 2 and 3, but never over a page turn. The text may come out smaller, because pages cannot always be filled to the bottom. A paragraph too long to fit is still split, and the app says so.

## Booklets

Each sheet of paper is folded in half to make four booklet pages, so a booklet's page count is always a multiple of 4. The PDF has the pages already in folding order. Print double-sided, flipping on the short edge, then stack and fold. There are also settings for printers that flip on the long edge or only print one side.

## Limits

- Documents are laid out again, not copied exactly. Headings, bold, lists, tables, pictures, alignment and relative font sizes are kept. Page headers and footers, text columns, background colours and the original typeface are not.
- Pictures that a web page loads from the internet are left out, because fetching them would contact a server.
- Old `.doc` files need to be saved as `.docx` first.

## Development

```
npm install
npm run build   # writes docs/index.html
npm test        # builds, then runs the tests
```

The browser tests need Playwright with Chromium, and `pdftotext` from Poppler.

Licences for the bundled fonts are in `fonts/`.
