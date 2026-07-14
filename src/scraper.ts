import { chromium, type Locator, type Page } from 'playwright';
import type { OutputProgress, Profesional, ScraperConfig } from './types.js';
import { getStartPage, loadProgress, randomDelay, saveCheckpoint } from './utils.js';

const CONFIG: ScraperConfig = {
  url: 'https://reps.sanidad.gob.es/reps-web/inicio.htm',
  provincia: 'VALENCIA',
  headless: false,
  checkpointEvery: 20,
  recordsPerPage: 5,
  maxRecordsPerFile: 5000,
  outputFile: 'profesionales_valencia.json',
  idsFile: 'profesionales_valencia.ids.json',
  // maxPages: 1, // Descomentar para prueba rápida con 1 página
};

async function getCurrentPageNum(page: Page): Promise<number> {
  return page.evaluate(() => {
    const active = document.querySelector('#profesionalTable_paginate .paginate_button.active a');
    return parseInt(active?.textContent ?? '1', 10);
  });
}

async function getTotalRecords(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const w = window as unknown as {
      $?: (selector: string) => {
        dataTable: () => { fnSettings: () => { _iRecordsTotal?: number } };
      };
    };
    if (!w.$) return null;

    try {
      const total = w.$('#profesionalTable').dataTable().fnSettings()._iRecordsTotal;
      return typeof total === 'number' ? total : null;
    } catch {
      return null;
    }
  });
}

async function goToPage(page: Page, targetPage: number, recordsPerPage: number): Promise<void> {
  if (targetPage <= 1) return;

  console.log(`Saltando a la página ${targetPage} según progreso guardado...`);
  await randomDelay(500, 1000);

  await Promise.all([
    page.waitForResponse('**/listProfesionalesServiceJson.json**', { timeout: 120_000 }),
    page.evaluate(
      ({ pageNum, pageSize }) => {
        const w = window as unknown as {
          $?: (selector: string) => {
            dataTable: () => {
              fnSettings: () => { _iDisplayStart: number };
              fnDraw: (resetPaging?: boolean) => void;
            };
          };
        };
        if (!w.$) throw new Error('jQuery no disponible');

        const dt = w.$('#profesionalTable').dataTable();
        const settings = dt.fnSettings();
        settings._iDisplayStart = (pageNum - 1) * pageSize;
        dt.fnDraw(false);
      },
      { pageNum: targetPage, pageSize: recordsPerPage }
    ),
  ]);

  await page.locator('#profesionalTable tbody tr').first().waitFor({ state: 'visible', timeout: 30000 });

  const currentPage = await getCurrentPageNum(page);
  if (currentPage !== targetPage) {
    console.warn(`Advertencia: se solicitó página ${targetPage} pero la tabla muestra página ${currentPage}.`);
  } else {
    console.log(`En página ${currentPage}.`);
  }
}

async function closeModal(page: Page): Promise<void> {
  const modal = page.locator('#modalProfesional');
  const isVisible = await modal.isVisible().catch(() => false);

  if (!isVisible) return;

  await page.keyboard.press('Escape');
  await randomDelay(300, 600);

  if (await modal.isVisible().catch(() => false)) {
    await modal.getByLabel('Close').click();
    await randomDelay(300, 600);
  }

  await modal.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
}

async function extractDatosPersonales(modal: Locator): Promise<Profesional['datosPersonales']> {
  const nombre = (await modal.locator('#nombreModal').innerText()).trim();
  const primerApellido = (await modal.locator('#apellido1Modal').innerText()).trim();
  const segundoApellido = (await modal.locator('#apellido2Modal').innerText()).trim();

  return { nombre, primerApellido, segundoApellido };
}

async function extractDatosAcademicos(modal: Locator): Promise<Profesional['datosAcademicos']> {
  const datosAcademicos: Profesional['datosAcademicos'] = [];

  await modal.getByRole('link', { name: 'Datos Academicos' }).click();
  await randomDelay(400, 800);

  const subTabsContainer = modal.locator('#pestanasTitulaciones');
  const subTabLinks = subTabsContainer.locator('li:not(.ui-tabs-hide) a:visible');
  const subTabCount = await subTabLinks.count();

  if (subTabCount === 0) {
    return datosAcademicos;
  }

  for (let i = 0; i < subTabCount; i++) {
    const subTab = subTabsContainer.locator('li:not(.ui-tabs-hide) a:visible').nth(i);
    await subTab.click();
    await randomDelay(400, 800);

    const visiblePanel = modal.locator('#pestanasTitulaciones .ui-tabs-panel:visible');
    const rows = visiblePanel.locator('table tbody tr');
    const rowCount = await rows.count();

    for (let j = 0; j < rowCount; j++) {
      const row = rows.nth(j);
      const cells = row.locator('td');
      const cellCount = await cells.count();

      if (cellCount < 2) continue;

      const titulacion = (await cells.nth(0).innerText()).trim();
      const fechaObtencion = (await cells.nth(1).innerText()).trim();

      if (titulacion || fechaObtencion) {
        const key = `${titulacion}|${fechaObtencion}`;
        const exists = datosAcademicos.some(
          (d) => `${d.titulacion}|${d.fechaObtencion}` === key
        );
        if (!exists) {
          datosAcademicos.push({ titulacion, fechaObtencion });
        }
      }
    }
  }

  return datosAcademicos;
}

async function extractSituacionProfesional(modal: Locator): Promise<Profesional['situacionProfesional']> {
  const situacionProfesional: Profesional['situacionProfesional'] = [];

  await modal.getByRole('link', { name: 'Situación Profesional' }).click();
  await randomDelay(400, 800);

  const rows = modal.locator('#situacionProfesionalTable tbody tr');
  const rowCount = await rows.count();

  for (let i = 0; i < rowCount; i++) {
    const row = rows.nth(i);
    const cells = row.locator('td');
    const cellCount = await cells.count();

    if (cellCount < 2) continue;

    const categoria = (await cells.nth(0).innerText()).trim();
    const funcion = (await cells.nth(1).innerText()).trim();

    if (categoria || funcion) {
      situacionProfesional.push({ categoria, funcion });
    }
  }

  return situacionProfesional;
}

async function extractProfesional(page: Page, codProfesional: string): Promise<Profesional> {
  const modal = page.locator('#modalProfesional');
  await modal.waitFor({ state: 'visible', timeout: 15000 });

  const datosPersonales = await extractDatosPersonales(modal);
  const datosAcademicos = await extractDatosAcademicos(modal);
  const situacionProfesional = await extractSituacionProfesional(modal);

  console.log(
    `  Extraído: ${datosPersonales.nombre} ${datosPersonales.primerApellido} ${datosPersonales.segundoApellido} (ID: ${codProfesional})`
  );

  return { datosPersonales, datosAcademicos, situacionProfesional };
}

async function processPage(
  page: Page,
  progress: OutputProgress,
  config: ScraperConfig,
  getShouldStop: () => boolean,
  onSaved: () => void
): Promise<number> {
  let processedOnPage = 0;
  let skippedOnPage = 0;
  const rows = page.locator('#profesionalTable tbody tr');
  const rowCount = await rows.count();

  for (let i = 0; i < rowCount; i++) {
    if (getShouldStop()) break;
    const row = page.locator('#profesionalTable tbody tr').nth(i);
    const verButton = row.getByRole('button', { name: 'Ver' });
    const codProfesional = (await verButton.getAttribute('id')) ?? `unknown-${i}`;

    if (progress.processedIds.has(codProfesional)) {
      skippedOnPage++;
      continue;
    }

    try {
      await randomDelay(500, 1200);

      const [response] = await Promise.all([
        page.waitForResponse('**/retrieveProfesionalInfoJson.json**', { timeout: 30000 }),
        verButton.click(),
      ]);

      if (!response.ok()) {
        throw new Error(`Respuesta HTTP ${response.status()} al obtener detalle`);
      }

      const profesional = await extractProfesional(page, codProfesional);
      progress.profesionales.push(profesional);
      progress.processedIds.add(codProfesional);
      processedOnPage++;

      if (progress.profesionales.length % config.checkpointEvery === 0) {
        saveCheckpoint(progress, 'checkpoint');
        onSaved();
      }
    } catch (err) {
      console.error(`Error en profesional ${codProfesional}:`, err);
    } finally {
      await closeModal(page);
    }
  }

  if (skippedOnPage > 0) {
    console.log(`  Saltados (ya procesados): ${skippedOnPage}`);
  }

  return processedOnPage;
}

async function main(): Promise<void> {
  const progress = loadProgress(CONFIG.outputFile, CONFIG.idsFile, CONFIG.maxRecordsPerFile);
  let shouldStop = false;
  let lastSavedPartCount = progress.profesionales.length;
  let lastSavedPart = progress.outputPart;

  const afterSave = (): void => {
    lastSavedPartCount = progress.profesionales.length;
    lastSavedPart = progress.outputPart;
  };

  const persistProgress = (reason: string): void => {
    if (
      progress.profesionales.length === lastSavedPartCount &&
      progress.outputPart === lastSavedPart
    ) {
      return;
    }
    saveCheckpoint(progress, reason);
    afterSave();
  };

  const handleStopSignal = (signal: string): void => {
    if (shouldStop) return;
    shouldStop = true;
    console.log(`\nSeñal ${signal} recibida. Guardando progreso antes de salir...`);
    persistProgress('interrupción');
    process.exit(0);
  };

  process.on('SIGINT', () => handleStopSignal('SIGINT'));
  process.on('SIGTERM', () => handleStopSignal('SIGTERM'));

  console.log(`Iniciando scraper REPS — provincia: ${CONFIG.provincia}`);
  if (CONFIG.maxPages) {
    console.log(`Modo prueba: máximo ${CONFIG.maxPages} página(s).`);
  }

  const browser = await chromium.launch({ headless: CONFIG.headless });
  const page = await browser.newPage();
  page.setDefaultTimeout(120_000);

  try {
    await page.goto(CONFIG.url, { waitUntil: 'domcontentloaded', timeout: 120_000 });

    await page.waitForResponse('**/loadProvinciaComboJson.json**', { timeout: 30000 });
    await randomDelay(500, 1000);

    await page.getByLabel('Provincia').selectOption({ label: CONFIG.provincia });
    await randomDelay(400, 800);

    await Promise.all([
      page.waitForResponse('**/listProfesionalesServiceJson.json**', { timeout: 60000 }),
      page.getByText('Filtrar', { exact: true }).click(),
    ]);

    await page.locator('#profesionalTable').waitFor({ state: 'visible', timeout: 30000 });
    console.log('Tabla de resultados visible.');

    const recordCount = progress.processedIds.size;
    const startPage = getStartPage(recordCount, CONFIG.recordsPerPage);
    const totalRecords = await getTotalRecords(page);

    if (totalRecords !== null && recordCount >= totalRecords) {
      console.log(`Scraping ya completado: ${recordCount}/${totalRecords} registros guardados.`);
      return;
    }

    if (startPage > 1) {
      console.log(
        `Progreso detectado: ${recordCount} registros → reanudando en página ${startPage} (${CONFIG.recordsPerPage} por página).`
      );
      await goToPage(page, startPage, CONFIG.recordsPerPage);
    }

    let pageNum = startPage;

    while (true) {
      if (shouldStop) break;

      console.log(`\n--- Página ${pageNum} ---`);
      const processed = await processPage(page, progress, CONFIG, () => shouldStop, afterSave);
      console.log(`Procesados en esta página: ${processed}`);
      persistProgress('fin de página');

      if (shouldStop) break;

      if (CONFIG.maxPages && pageNum >= CONFIG.maxPages) {
        console.log(`Límite de páginas alcanzado (${CONFIG.maxPages}).`);
        break;
      }

      const nextBtn = page.locator('#profesionalTable_next');
      const isDisabled = await nextBtn.evaluate((el) => el.classList.contains('disabled'));

      if (isDisabled) {
        console.log('No hay más páginas.');
        break;
      }

      await randomDelay(800, 1500);

      await Promise.all([
        page.waitForResponse('**/listProfesionalesServiceJson.json**', { timeout: 60000 }),
        nextBtn.click(),
      ]);

      await page.locator('#profesionalTable tbody tr').first().waitFor({ state: 'visible', timeout: 30000 });
      pageNum++;
    }

    persistProgress('final');
    console.log(`\nScraping finalizado. Total: ${progress.processedIds.size} profesionales.`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error('Error fatal:', err);
  process.exit(1);
});
