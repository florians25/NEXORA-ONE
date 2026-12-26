/** PDF in neuem Tab */
export const openTab = (url: string) => { window.open(url, "_blank", "noopener"); };
/** Datei aus dem Speicher als Download anbieten */
export function save(file: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = name;
  link.click();
  setTimeout(() => { URL.revokeObjectURL(link.href); }, 60_000);
}
/** Als Download statt Seitenwechsel: Ein Fehler verlässt die Anwendung nicht. */
export function download(url: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = "";
  link.click();
}
