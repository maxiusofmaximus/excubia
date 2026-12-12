import type { Status } from "@/lib/session";
import neutral128 from "@/assets/alfred/alfred-neutral-128.webp";
import neutral384 from "@/assets/alfred/alfred-neutral-384.webp";
import thinking128 from "@/assets/alfred/alfred-thinking-128.webp";
import working128 from "@/assets/alfred/alfred-working-128.webp";
import done128 from "@/assets/alfred/alfred-done-128.webp";
import error128 from "@/assets/alfred/alfred-error-128.webp";
import blink128 from "@/assets/alfred/alfred-blink-128.webp";

// La cara de Alfred cambia con lo que está haciendo el agente.
const FACE: Record<Status, string> = {
  idle: neutral128,
  working: working128,
  blocked: thinking128,
  done: done128,
  failed: error128,
};

export function AlfredFace({ status, size = 40, large = false }: { status: Status; size?: number; large?: boolean }) {
  const src = large && status === "idle" ? neutral384 : FACE[status];
  return (
    <div className="avatar" style={{ "--avatar-px": `${size}px` } as React.CSSProperties}>
      <img src={src} alt="Alfred" draggable={false} />
    </div>
  );
}

export const alfredBlink = blink128;
