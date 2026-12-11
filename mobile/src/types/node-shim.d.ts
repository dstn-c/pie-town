// Minimal ambient declarations so tsc accepts type-only imports from tools/prep/src/overpass.ts
// without pulling full @types/node into the React Native global scope.
declare module "node:crypto" {
  export function createHash(algorithm: string): {
    update(data: string): { digest(encoding: string): string };
  };
}
declare module "node:fs/promises" {
  export function mkdir(path: string, options?: unknown): Promise<void>;
  export function readFile(path: string, encoding?: string): Promise<string>;
  export function writeFile(path: string, data: string, encoding?: string): Promise<void>;
}
declare module "node:path" {
  export function join(...paths: string[]): string;
}
declare namespace NodeJS {
  interface ErrnoException extends Error {
    code?: string;
  }
}
