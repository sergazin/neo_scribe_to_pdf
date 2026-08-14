# neo_scribe_to_pdf

A local CLI tool that converts Amazon Kindle Scribe notebooks from an `nbk` file into a multi-page vector PDF. Optionally, each page can also be saved as a separate SVG file.

Conversion is performed entirely on your computer: the file is not sent to Amazon or any other external service.

## Features

- accepts a path to either an `nbk` file or a notebook directory containing one;
- restores the correct order of all pages;
- decodes the coordinates, width, color, and opacity of stylus strokes;
- accounts for affine transformations applied to moved strokes;
- creates PDFs with vector lines that remain sharp at any zoom level;
- can export each page as a separate SVG file;
- supports `local_delta_fragments` used by newer versions of the Scribe firmware.

## Global Installation with Bun and GitHub

[Bun](https://bun.sh/) version 1.1 or later is required.

Bun runs TypeScript directly, so a compiled `dist/` directory is not required for installation.

```bash
bun add --global git+https://github.com/sergazin/neo_scribe_to_pdf.git
```

After installation, the following command is available globally:

```bash
neo_scribe_to_pdf help
```

To update to the latest version from the repository, run the same command with the `--force` flag:

```bash
bun add --global --force git+https://github.com/sergazin/neo_scribe_to_pdf.git
```

## Local Development

```bash
git clone https://github.com/sergazin/neo_scribe_to_pdf.git
cd neo_scribe_to_pdf
bun install
bun run check
bun link
```

## Usage

Using the file directly:

```bash
neo_scribe_to_pdf /path/to/nbk --output notebook.pdf
```

Using a Kindle notebook directory containing the `nbk` file:

```bash
neo_scribe_to_pdf /path/to/.notebooks/UUID --output notebook.pdf
```

Creating a PDF and separate SVG pages:

```bash
neo_scribe_to_pdf /path/to/nbk \
  --output notebook.pdf \
  --svg-dir notebook-pages
```

If the PDF already exists, the CLI will stop. Use `--force` to overwrite it explicitly.

```text
Usage: neo_scribe_to_pdf [options] <input>

Options:
  -o, --output <pdf>         path to the output PDF
  --svg-dir <directory>      also save pages as SVG files
  -f, --force                overwrite an existing PDF
  -q, --quiet                suppress progress output
  -V, --version              show the version number
  -h, --help                 show help
```

Both help forms are supported:

```bash
neo_scribe_to_pdf help
neo_scribe_to_pdf --help
```

## Project Checks

```bash
bun run check
```

This command checks the TypeScript types without generating `dist/` and runs the decoder tests.

## Limitations

- Stylus strokes are restored, but built-in Kindle background templates (ruled paper, graph paper, calendars, and so on) are not yet rendered. Blank pages and all handwritten strokes are preserved.
- Pencil and shader textures are approximated using vector opacity; standard pen and highlighter strokes are reproduced with exact coordinates.
- The NBK format is not documented by Amazon and may change in future firmware versions. If the CLI encounters an unknown variant, it exits with an error without modifying the source file.

## Format Origins and License

KDF/NMDL decoding is based on format research from John Howell's **KFX Input** plugin. The project is therefore distributed under the GPL-3.0-only license. The Amazon Ion parser uses the Apache-2.0-licensed `ion-js` package.
