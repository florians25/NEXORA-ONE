/** PDF in neuem Tab */
export const openTab = (url: string) => { window.open(url, "_blank", "noopener"); };
/** Als Download statt Seitenwechsel: Ein Fehler verlässt die Anwendung nicht. */
export function download(url: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = "";
  link.click();
}
