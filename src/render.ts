import { createWriteStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import PDFDocument from "pdfkit";

import type { Notebook, NotebookPage, Stroke, StrokePoint } from "./notebook.js";

interface StrokeRun {
  points: StrokePoint[];
  width: number;
  opacity: number;
}

function runs(stroke: Stroke): StrokeRun[] {
  if (stroke.points.length === 0) return [];
  if (stroke.points.length === 1) {
    const point = stroke.points[0]!;
    return [{ points: [point], width: point.width, opacity: stroke.opacity * point.density }];
  }

  const output: StrokeRun[] = [];
  let current: StrokeRun | undefined;
  for (let i = 1; i < stroke.points.length; i += 1) {
    const from = stroke.points[i - 1]!;
    const to = stroke.points[i]!;
    const width = Math.round(to.width * 10) / 10;
    const opacity = Math.max(0, Math.min(1, stroke.opacity * to.density));
    if (!current || current.width !== width || Math.abs(current.opacity - opacity) > 0.005) {
      current = { points: [from, to], width, opacity };
      output.push(current);
    } else {
      current.points.push(to);
    }
  }
  return output;
}

function number(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(3).replace(/\.?0+$/, "");
}

export function pageToSvg(page: NotebookPage): string {
  const content: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${page.width}" height="${page.height}" viewBox="0 0 ${page.width} ${page.height}">`,
    `  <rect width="100%" height="100%" fill="#ffffff"/>`,
  ];
  for (const stroke of page.strokes) {
    for (const run of runs(stroke)) {
      if (run.points.length === 1) {
        const point = run.points[0]!;
        content.push(
          `  <circle cx="${number(point.x)}" cy="${number(point.y)}" r="${number(run.width / 2)}" fill="${stroke.color}" opacity="${number(run.opacity)}"/>`,
        );
        continue;
      }
      const d = run.points
        .map((point, index) => `${index === 0 ? "M" : "L"} ${number(point.x)} ${number(point.y)}`)
        .join(" ");
      content.push(
        `  <path d="${d}" fill="none" stroke="${stroke.color}" stroke-width="${number(run.width)}" stroke-linecap="round" stroke-linejoin="round" opacity="${number(run.opacity)}"/>`,
      );
    }
  }
  content.push("</svg>", "");
  return content.join("\n");
}

export async function writeSvgPages(notebook: Notebook, outputDirectory: string): Promise<string[]> {
  const absolute = path.resolve(outputDirectory);
  await mkdir(absolute, { recursive: true });
  const width = String(notebook.pages.length).length;
  const files: string[] = [];
  for (let index = 0; index < notebook.pages.length; index += 1) {
    const filename = `page-${String(index + 1).padStart(width, "0")}.svg`;
    const outputPath = path.join(absolute, filename);
    await writeFile(outputPath, pageToSvg(notebook.pages[index]!), "utf8");
    files.push(outputPath);
  }
  return files;
}

export async function writePdf(notebook: Notebook, outputPath: string): Promise<string> {
  const absolute = path.resolve(outputPath);
  await mkdir(path.dirname(absolute), { recursive: true });
  const document = new PDFDocument({
    autoFirstPage: false,
    compress: true,
    info: {
      Title: path.basename(absolute, path.extname(absolute)),
      Creator: "neo_scribe_to_pdf",
      Producer: "PDFKit",
    },
  });
  const stream = createWriteStream(absolute);
  document.pipe(stream);

  for (const page of notebook.pages) {
    const scale = 72 / page.normalizedPpi;
    const pageWidth = page.width * scale;
    const pageHeight = page.height * scale;
    document.addPage({ size: [pageWidth, pageHeight], margin: 0 });
    document.save().rect(0, 0, pageWidth, pageHeight).fill("#ffffff").restore();

    for (const stroke of page.strokes) {
      for (const run of runs(stroke)) {
        if (run.opacity <= 0 || run.points.length === 0) continue;
        document.save();
        document.opacity(run.opacity).fillColor(stroke.color).strokeColor(stroke.color);
        if (run.points.length === 1) {
          const point = run.points[0]!;
          document.circle(point.x * scale, point.y * scale, (run.width * scale) / 2).fill();
        } else {
          const first = run.points[0]!;
          document
            .lineWidth(Math.max(0.05, run.width * scale))
            .lineCap("round")
            .lineJoin("round")
            .moveTo(first.x * scale, first.y * scale);
          for (const point of run.points.slice(1)) {
            document.lineTo(point.x * scale, point.y * scale);
          }
          document.stroke();
        }
        document.restore();
      }
    }
  }

  const completion = new Promise<void>((resolve, reject) => {
    stream.on("finish", resolve);
    stream.on("error", reject);
    document.on("error", reject);
  });
  document.end();
  await completion;
  return absolute;
}
