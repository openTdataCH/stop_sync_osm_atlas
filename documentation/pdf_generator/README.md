# Documentation PDF generator

This folder contains the script and CSS that generate one PDF from the app- and engine-owned Markdown documentation.

## How it works

The PDF build follows a three-stage process:
1. **Local Mermaid rendering**: `scripts/render_docs_mermaid.mjs` discovers Mermaid blocks and renders content-addressed SVGs with the project's pinned Mermaid package and local Chromium. The render page blocks HTTP(S) requests. The Docker build performs this in its own Node stage; no diagram source is sent over the network at runtime.
2. **Markdown to HTML**: `build_docs_pdf.py` takes the pages of `documentation/` and `engine/documentation/` in the order of the portal's sidebar from `backend/services/docs_sources.py`, replaces links between pages with anchors, injects stats placeholders, rewrites repository links to GitHub blob URLs with the portal's helper, and embeds the pre-rendered Mermaid SVGs.
3. **WeasyPrint rendering**: It renders the combined HTML plus `docs_print.css` into the final PDF.

## Usage

**Prerequisites:**
- The Python dependencies used by the web/docs stack must be installed, including `mistune` and `weasyprint`.
- Node dependencies must be installed with `npm ci`.
- A local Chrome or Chromium executable is required only when Mermaid assets are missing or have changed. The production image installs Chromium in the dedicated diagram build stage.

You can run the script via the VS Code Tasks:
- `Tasks: Run Task` -> `Docs` -> `Build PDF`

Or directly from your terminal:
```bash
npm run docs:build-pdf
```

The combined command first updates only missing diagram assets and then runs the Python PDF generator. The Python generator never sends diagram source to an external rendering service: when an SVG is missing locally it tries to download the CI-rendered set for the running commit (`backend/services/docs_diagrams.py`), and if still unavailable it replaces the diagram with a note pointing to the online page, dates the cached PDF to epoch so the next request retries, and prints `npm run docs:render-mermaid` to stderr.

## Generated files

The generated Markdown and HTML bundles, local Mermaid/SVG assets, and final PDF are placed inside `documentation/generated/`. This directory is ignored by Git. Docker copies the build-stage Mermaid assets into the application image so runtime PDF exports need neither Node nor network access.
