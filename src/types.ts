export interface Profesional {
  datosPersonales: {
    nombre: string;
    primerApellido: string;
    segundoApellido: string;
  };
  datosAcademicos: Array<{ titulacion: string; fechaObtencion: string }>;
  situacionProfesional: Array<{ categoria: string; funcion: string }>;
}

export interface ScraperConfig {
  url: string;
  provincia: string;
  headless: boolean;
  checkpointEvery: number;
  recordsPerPage: number;
  maxRecordsPerFile: number;
  outputFile: string;
  idsFile: string;
  maxPages?: number;
}

export interface OutputProgress {
  profesionales: Profesional[];
  processedIds: Set<string>;
  outputPart: number;
  outputFile: string;
  idsFile: string;
  maxRecordsPerFile: number;
}
