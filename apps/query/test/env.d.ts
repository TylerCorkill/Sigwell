// Vite replaces import.meta.glob at transform time; `vite/client` types are not a direct dependency.
interface ImportMeta {
  glob(
    pattern: string,
    options: { query: string; import: string; eager: true },
  ): Record<string, unknown>
}
