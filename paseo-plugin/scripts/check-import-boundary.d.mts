export interface ImportBoundaryViolation {
  file: string;
  specifier: string;
  package: string;
  reason: string;
  side: "server" | "client";
}

export interface ImportBoundaryResult {
  declared: string[];
  entries: string[];
  scannedServer: string[];
  scannedClient: string[];
  violations: ImportBoundaryViolation[];
}

export function checkImportBoundary(root?: string): ImportBoundaryResult;
