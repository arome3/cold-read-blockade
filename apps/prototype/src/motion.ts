// Small DOM motions shared by the table screens.

const reduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * A bid in flight: a brass chip leaves the bidder (a rival's card, or your Bid button) and lands on the bid plate,
 * which takes the hit. Purely visual; the plate already shows the new bid underneath.
 */
export function flyChip(from: Element | null, to: Element | null, text: string, onLand?: () => void) {
  if (!from || !to || reduced()) return onLand?.();
  const a = from.getBoundingClientRect();
  const b = to.getBoundingClientRect();
  if (!a.width || !b.width) return;
  const chip = document.createElement('div');
  chip.className = 'bid-chip';
  chip.textContent = text;
  document.body.appendChild(chip);
  const x0 = a.left + a.width / 2;
  const y0 = a.top + a.height / 2;
  const x1 = b.left + b.width / 2;
  const y1 = b.top + b.height * 0.55;
  // an arc: up and over, then down onto the plate
  const mx = (x0 + x1) / 2;
  const my = Math.min(y0, y1) - 90;
  const anim = chip.animate(
    [
      { transform: `translate(${x0}px, ${y0}px) translate(-50%, -50%) scale(0.6) rotate(-12deg)`, opacity: 0 },
      { transform: `translate(${x0}px, ${y0}px) translate(-50%, -50%) scale(1.05) rotate(-6deg)`, opacity: 1, offset: 0.12 },
      { transform: `translate(${mx}px, ${my}px) translate(-50%, -50%) scale(1.2) rotate(4deg)`, opacity: 1, offset: 0.55 },
      { transform: `translate(${x1}px, ${y1}px) translate(-50%, -50%) scale(0.9) rotate(0deg)`, opacity: 1, offset: 0.92 },
      { transform: `translate(${x1}px, ${y1}px) translate(-50%, -50%) scale(1.4)`, opacity: 0 },
    ],
    { duration: 620, easing: 'cubic-bezier(0.45, 0, 0.2, 1)' },
  );
  anim.onfinish = () => {
    chip.remove();
    onLand?.();
    // the plate is redrawn for each bid: hit the one on screen now
    (document.querySelector('.bidplate') ?? to).animate(
      [
        { transform: 'translateY(0) scale(1)' },
        { transform: 'translateY(6px) scale(1.035)', offset: 0.3 },
        { transform: 'translateY(0) scale(1)' },
      ],
      { duration: 380, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' },
    );
  };
}
