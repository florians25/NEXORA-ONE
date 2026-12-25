/** Nach einem Seitenwechsel geht der Fokus zur neuen Überschrift: Vorleser melden so die neue Seite. */
let due = false;
/** Wer auf der neuen Seite schon tippt oder klickt, behält seinen Fokus; sonst ginge der Rest der Eingabe verloren. */
for (const type of ["keydown", "input", "pointerdown"]) document.addEventListener(type, () => { due = false; }, true);

export function focusTitle(): boolean {
  const title = document.querySelector<HTMLElement>("main h1");
  title?.setAttribute("tabindex", "-1");
  title?.focus();
  return !!title;
}
export const expectPage = () => { due = true; };
export const pageReady = () => { if (due && focusTitle()) due = false; };
