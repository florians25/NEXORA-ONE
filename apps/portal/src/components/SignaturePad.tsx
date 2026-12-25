import { useEffect, useImperativeHandle, useRef, type Ref } from "react";

/** `image` liefert das PNG als Base64 oder undefined, solange nichts gezeichnet wurde. */
export interface Signature { clear: () => void; image: () => string | undefined }

/** Zeichenfläche für eine freiwillige Unterschrift. Der getippte Name bleibt immer die gleichwertige Alternative. */
export function SignaturePad({ label, ref }: { label: string; ref: Ref<Signature> }) {
  const canvas = useRef<HTMLCanvasElement>(null), drawn = useRef(false);
  // Immer dunkel auf weiß: das Bild wird unabhängig vom Farbschema gespeichert
  const clear = () => {
    const pen = canvas.current!.getContext("2d")!;
    pen.fillStyle = "#ffffff"; pen.fillRect(0, 0, 600, 200);
    pen.strokeStyle = "#161616"; pen.lineWidth = 2.5; pen.lineCap = "round";
    drawn.current = false;
  };
  useEffect(clear, []);
  useImperativeHandle(ref, () => ({ clear, image: () => (drawn.current ? canvas.current!.toDataURL("image/png").split(",")[1] : undefined) }));
  const point = (e: React.PointerEvent) => {
    const box = canvas.current!.getBoundingClientRect();
    return [((e.clientX - box.left) * 600) / box.width, ((e.clientY - box.top) * 200) / box.height] as const;
  };
  return <canvas ref={canvas} width={600} height={200} role="img" aria-label={label} className="nx-signature"
    onPointerDown={(e) => { const pen = canvas.current!.getContext("2d")!; e.currentTarget.setPointerCapture(e.pointerId); pen.beginPath(); pen.moveTo(...point(e)); }}
    onPointerMove={(e) => { if (!e.currentTarget.hasPointerCapture(e.pointerId)) return; const pen = canvas.current!.getContext("2d")!; pen.lineTo(...point(e)); pen.stroke(); drawn.current = true; }}/>;
}
