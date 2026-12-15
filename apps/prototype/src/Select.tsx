// A dropdown in the game's own style (dark glass, brass edge) instead of the operating system's menu.
// Same props shape as a native <select> with options, so call sites stay simple.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { play } from './sound';

export interface Opt<T> {
  value: T;
  label: string;
}

export default function Select<T extends string | number>({ value, options, onChange, ariaLabel, wide }: { value: T; options: Opt<T>[]; onChange: (v: T) => void; ariaLabel?: string; wide?: boolean }) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const cur = options.find((o) => o.value === value) ?? options[0];

  const place = () => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const h = Math.min(options.length * 38 + 12, 320);
    const up = window.innerHeight - r.bottom < h + 12 && r.top > h + 12;
    setPos({ left: r.left, top: up ? r.top - h - 6 : r.bottom + 6, width: Math.max(r.width, 140), up });
  };
  useLayoutEffect(() => {
    if (open) place();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => {
    if (!open) return;
    setHi(Math.max(0, options.findIndex((o) => o.value === value)));
    const away = (e: PointerEvent) => {
      if (!btn.current?.contains(e.target as Node) && !list.current?.contains(e.target as Node)) setOpen(false);
    };
    const move = () => place();
    window.addEventListener('pointerdown', away, true);
    window.addEventListener('resize', move);
    window.addEventListener('scroll', move, true);
    return () => {
      window.removeEventListener('pointerdown', away, true);
      window.removeEventListener('resize', move);
      window.removeEventListener('scroll', move, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const pick = (o: Opt<T>) => {
    play('select');
    onChange(o.value);
    setOpen(false);
    btn.current?.focus();
  };
  const key = (e: React.KeyboardEvent) => {
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      setOpen(true);
      return;
    }
    if (!open) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setHi((i) => Math.min(options.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(options[hi]); }
  };

  return (
    <>
      <button
        type="button"
        ref={btn}
        className={`gsel ${open ? 'open' : ''} ${wide ? 'wide' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => { play('hover'); setOpen((o) => !o); }}
        onKeyDown={key}
      >
        <span>{cur?.label}</span>
        <i aria-hidden="true" />
      </button>
      {open && pos &&
        createPortal(
          <ul ref={list} className={`gsel-list ${pos.up ? 'up' : ''}`} role="listbox" style={{ left: pos.left, top: pos.top, minWidth: pos.width }} onKeyDown={key}>
            {options.map((o, i) => (
              <li
                key={String(o.value)}
                role="option"
                aria-selected={o.value === value}
                className={`${o.value === value ? 'on' : ''} ${i === hi ? 'hi' : ''}`}
                onPointerEnter={() => setHi(i)}
                onClick={() => pick(o)}
              >
                {o.label}
              </li>
            ))}
          </ul>,
          document.body,
        )}
    </>
  );
}
