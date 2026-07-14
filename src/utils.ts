import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  existsSync,
  readdirSync,
} from 'fs';
import { join, dirname, extname, basename } from 'path';
import { fileURLToPath } from 'url';
import type { Profesional, OutputProgress } from './types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const OUTPUT_DIR = join(__dirname, '..', 'output');

export function randomDelay(min: number, max: number): Promise<void> {
  const ms = Math.floor(Math.random() * (max - min + 1)) + min;
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function ensureOutputDir(): void {
  if (!existsSync(OUTPUT_DIR)) {
    mkdirSync(OUTPUT_DIR, { recursive: true });
  }
}

/** Página desde la que reanudar según registros ya guardados (5 por página en REPS). */
export function getStartPage(recordCount: number, recordsPerPage: number): number {
  if (recordCount === 0) return 1;
  if (recordCount % recordsPerPage === 0) {
    return recordCount / recordsPerPage + 1;
  }
  return Math.floor(recordCount / recordsPerPage) + 1;
}

export function getPartFileName(outputFile: string, part: number): string {
  if (part <= 1) return outputFile;
  const ext = extname(outputFile);
  const base = basename(outputFile, ext);
  return `${base}.${part}${ext}`;
}

function listExistingParts(outputFile: string): number[] {
  ensureOutputDir();

  const ext = extname(outputFile);
  const base = basename(outputFile, ext);
  const parts: number[] = [];

  if (existsSync(join(OUTPUT_DIR, outputFile))) {
    parts.push(1);
  }

  const numberedPattern = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.(\\d+)\\${ext}$`);

  for (const file of readdirSync(OUTPUT_DIR)) {
    const match = file.match(numberedPattern);
    if (match) {
      parts.push(parseInt(match[1], 10));
    }
  }

  return [...new Set(parts)].sort((a, b) => a - b);
}

function readPartRecords(outputFile: string, part: number): Profesional[] {
  const path = join(OUTPUT_DIR, getPartFileName(outputFile, part));
  if (!existsSync(path)) return [];

  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as Profesional[];
  } catch (err) {
    console.warn(`No se pudo leer ${path}.`, err);
    return [];
  }
}

export function loadProgress(
  outputFile: string,
  idsFile: string,
  maxRecordsPerFile: number
): OutputProgress {
  ensureOutputDir();

  const idsPath = join(OUTPUT_DIR, idsFile);
  let processedIds = new Set<string>();

  if (existsSync(idsPath)) {
    try {
      const raw = readFileSync(idsPath, 'utf-8');
      const ids = JSON.parse(raw) as string[];
      processedIds = new Set(ids);
      console.log(`Reanudando: ${processedIds.size} IDs ya procesados.`);
    } catch (err) {
      console.warn(`No se pudo leer ${idsPath}, se inicia sin IDs previos.`, err);
    }
  }

  const parts = listExistingParts(outputFile);
  let outputPart = 1;
  let profesionales: Profesional[] = [];

  if (parts.length > 0) {
    const highestPart = Math.max(...parts);
    const highestRecords = readPartRecords(outputFile, highestPart);
    const part1Records = parts.includes(1) ? readPartRecords(outputFile, 1) : [];

    if (
      highestPart === 1 &&
      part1Records.length >= maxRecordsPerFile &&
      !parts.includes(2)
    ) {
      outputPart = 2;
      profesionales = [];
      console.log(
        `Archivo principal con ${part1Records.length} registros (sin dividir). Continuando en ${getPartFileName(outputFile, 2)}.`
      );
    } else if (highestRecords.length >= maxRecordsPerFile) {
      outputPart = highestPart + 1;
      profesionales = [];
      console.log(
        `Parte ${highestPart} completa (${maxRecordsPerFile} registros). Continuando en ${getPartFileName(outputFile, outputPart)}.`
      );
    } else {
      outputPart = highestPart;
      profesionales = highestRecords;
      console.log(
        `Reanudando ${getPartFileName(outputFile, outputPart)}: ${profesionales.length} profesionales.`
      );
    }
  }

  return {
    profesionales,
    processedIds,
    outputPart,
    outputFile,
    idsFile,
    maxRecordsPerFile,
  };
}

export function saveCheckpoint(progress: OutputProgress, reason = 'checkpoint'): void {
  ensureOutputDir();

  const partFile = getPartFileName(progress.outputFile, progress.outputPart);
  const jsonPath = join(OUTPUT_DIR, partFile);
  const idsPath = join(OUTPUT_DIR, progress.idsFile);

  const totalInParts = progress.processedIds.size;
  const currentPartCount = progress.profesionales.length;

  writeFileSync(jsonPath, JSON.stringify(progress.profesionales, null, 2), 'utf-8');
  writeFileSync(idsPath, JSON.stringify([...progress.processedIds], null, 2), 'utf-8');

  console.log(
    `Guardado (${reason}): ${currentPartCount} en ${partFile}, ${totalInParts} IDs total.`
  );

  if (currentPartCount >= progress.maxRecordsPerFile) {
    progress.outputPart += 1;
    progress.profesionales = [];
    console.log(
      `Límite de ${progress.maxRecordsPerFile} alcanzado. Nuevo archivo: ${getPartFileName(progress.outputFile, progress.outputPart)}.`
    );
  }
}
