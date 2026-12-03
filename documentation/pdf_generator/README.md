# Documentation PDF generator

This folder holds `build_docs_pdf.py` and `docs_print.css`, which turn the Markdown of both repositories into one PDF. The documentation explains how it works, so it reads the same on the site, in the PDF and here:

- [A2.5 Reports and PDFs](../2.5%20Reports%20and%20PDFs.md#documentation-pdf): the background task, the pre-rendered Mermaid diagrams and their fallback, and the cache.
- [A2.8 Documentation portal](../2.8%20Documentation%20portal.md#pdf-export): which pages go in and how links between pages become anchors.

## Build it locally

You need the web app's Python dependencies (including `mistune` and `weasyprint`), the Node dependencies (`npm ci`), and a local Chrome or Chromium when Mermaid diagrams are missing or have changed. Then run:

```bash
npm run docs:build-pdf
```

or the VS Code task **Docs → Build PDF**. The diagrams, the HTML and the PDF are written to `documentation/generated/`, which Git ignores.
