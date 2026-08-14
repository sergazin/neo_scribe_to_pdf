#!/usr/bin/env bun

import { access } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { Command } from "commander";

import { readNotebook } from "./notebook.js";
import { writePdf, writeSvgPages } from "./render.js";

interface CliOptions {
  output?: string;
  svgDir?: string;
  force: boolean;
  quiet: boolean;
}

function defaultOutput(input: string): string {
  const absolute = path.resolve(input);
  const inputName = path.basename(absolute).toLowerCase() === "nbk" ? "notebook" : path.basename(absolute);
  return path.join(path.dirname(absolute), `${inputName}.pdf`);
}

async function exists(filename: string): Promise<boolean> {
  try {
    await access(filename);
    return true;
  } catch {
    return false;
  }
}

const program = new Command()
  .name("neo_scribe_to_pdf")
  .version("0.1.0")
  .description("Convert an Amazon Kindle Scribe NBK notebook to vector PDF and SVG pages")
  .argument("<input>", "path to an nbk file or to a notebook directory containing nbk")
  .option("-o, --output <pdf>", "output PDF path")
  .option("--svg-dir <directory>", "also export individual SVG pages")
  .option("-f, --force", "overwrite an existing output PDF", false)
  .option("-q, --quiet", "suppress progress output", false)
  .action(async (input: string, options: CliOptions) => {
    const output = path.resolve(options.output ?? defaultOutput(input));
    if (!options.force && (await exists(output))) {
      throw new Error(`Output already exists: ${output} (use --force to overwrite)`);
    }

    const notebook = await readNotebook(input);
    const strokeCount = notebook.pages.reduce((sum, page) => sum + page.strokes.length, 0);
    if (!options.quiet) {
      process.stderr.write(
        `Found ${notebook.pages.length} page(s) and ${strokeCount} stroke(s) in ${notebook.sourcePath}\n`,
      );
    }

    await writePdf(notebook, output);
    if (!options.quiet) process.stderr.write(`PDF: ${output}\n`);

    if (options.svgDir) {
      const files = await writeSvgPages(notebook, options.svgDir);
      if (!options.quiet) process.stderr.write(`SVG: ${files.length} page(s) in ${path.resolve(options.svgDir)}\n`);
    }
  })
  .addHelpText(
    "after",
    `
Examples:
  neo_scribe_to_pdf ./nbk --output notebook.pdf
  neo_scribe_to_pdf ./notebook-folder --output notebook.pdf --svg-dir pages
  neo_scribe_to_pdf help`,
  );

const parsePromise =
  process.argv.length === 3 && process.argv[2] === "help"
    ? Promise.resolve(program.outputHelp())
    : program.parseAsync();

parsePromise.catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`neo_scribe_to_pdf: ${message}\n`);
  process.exitCode = 1;
});
