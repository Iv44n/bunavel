'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { h3, muted } from './ui';

// Requests per second, in thousands, from the HTTP routes table on /docs/discover/benchmarks.
const routes = [
  {
    name: 'GET /health',
    layers: [],
    note: 'No stages, so the route calls its handler directly.',
    rate: '108k',
    raw: '111k',
  },
  {
    name: 'POST /users',
    layers: ['validation'],
    note: 'The body is validated, then the handler runs.',
    rate: '72k',
    raw: '76k',
  },
  {
    name: 'GET /me',
    layers: ['guard', 'interceptor'],
    note: 'A guard and an interceptor wrap the handler.',
    rate: '84k',
    raw: '90k',
  },
  {
    name: 'POST /orders',
    layers: ['guard', 'interceptor', 'validation'],
    note: 'A guard, an interceptor and validation wrap the handler.',
    rate: '63k',
    raw: '66k',
  },
];

// The coil: one ring per stage around the handler. `layers` is fractional while it animates.
const CX = 320;
const CY = 330;
const PITCH = 62;
const CORE = 84;

const ease = (x: number) => {
  const t = Math.max(0, Math.min(1, x));

  return t * t * (3 - 2 * t);
};

const turn = (u: number) => Math.floor(u) + ease((u - Math.floor(u) - 0.25) / 0.75);

function radius(u: number, layers: number) {
  const r = (v: number) => CORE + PITCH * (layers - turn(v));

  if (u <= layers) return r(u);

  return r(layers) + (28 - r(layers)) * ease((u - layers) / 0.34);
}

function trace(from: number, to: number, layers: number) {
  const steps = Math.max(8, Math.ceil((to - from) * 72));
  let d = '';

  for (let i = 0; i <= steps; i++) {
    const u = from + ((to - from) * i) / steps;
    const a = 2 * Math.PI * u;
    const r = radius(u, layers);

    d +=
      (i ? 'L' : 'M') + (CX - r * Math.cos(a)).toFixed(1) + ' ' + (CY + r * Math.sin(a)).toFixed(1);
  }

  return d;
}

export function RouteCoil() {
  const [route, setRoute] = useState(3);
  const [layers, setLayers] = useState(3);
  const layersRef = useRef(3);
  const raf = useRef(0);
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');

  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  function set(value: number) {
    layersRef.current = value;
    setLayers(value);
  }

  function pick(i: number) {
    const from = layersRef.current;
    const to = routes[i].layers.length;

    cancelAnimationFrame(raf.current);
    setRoute(i);
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (still || from === to) return set(to);

    const start = performance.now();

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / 650);

      set(t === 1 ? to : from + (to - from) * ease(t));

      if (t < 1) raf.current = requestAnimationFrame(tick);
    };

    raf.current = requestAnimationFrame(tick);
  }

  const current = routes[route];
  const settled = layers === current.layers.length;
  const stem = CX - (CORE + PITCH * layers);
  const coil = `M${stem.toFixed(1)} -700L${trace(0, layers + 0.34, layers).slice(1)}`;
  const label = `A request travels through ${
    current.layers.length ? `${current.layers.join(', ')}, then ` : ''
  }the handler`;

  return (
    <div className="flex flex-col justify-between overflow-hidden rounded-[20px] bg-(--h-blue)">
      <div className="overflow-hidden px-[clamp(20px,5vw,88px)]">
        <svg
          viewBox="0 0 640 636"
          role="img"
          aria-label={label}
          className="mt-10 block h-auto w-full overflow-visible"
        >
          <path
            d={coil}
            fill="none"
            strokeWidth="50"
            strokeLinejoin="round"
            style={{ stroke: 'var(--h-ink)' }}
          />
          <path
            className="motion-reduce:hidden"
            d={coil}
            pathLength={100}
            fill="none"
            strokeWidth="18"
            strokeLinecap="round"
            strokeDasharray="0.01 200"
            style={{ stroke: 'var(--h-accent)' }}
          >
            <animate
              attributeName="stroke-dashoffset"
              from="0"
              to="-100"
              dur="3.2s"
              begin="0s"
              repeatCount="indefinite"
            />
          </path>
          <circle cx="320" cy="330" r="64" fill="#FF8A33" />
          <text x="320" y="338" textAnchor="middle" fontSize="24" fontWeight="500" fill="#211A2B">
            handler
          </text>
          {settled &&
            current.layers.map((text, k) => (
              <g key={`${route}-${k}`}>
                <path id={`${uid}-arc${k}`} d={trace(k + 0.02, k + 0.48, layers)} fill="none" />
                <text
                  dy="8"
                  textAnchor="middle"
                  fontSize="24"
                  fontWeight="500"
                  letterSpacing="0.4"
                  style={{ fill: 'var(--h-blue)' }}
                >
                  <textPath href={`#${uid}-arc${k}`} startOffset="50%">
                    {text}
                  </textPath>
                </text>
              </g>
            ))}
        </svg>
      </div>
      <div className="flex flex-col gap-3.5 px-[clamp(20px,2.6vw,40px)] pt-7 pb-9">
        <div role="group" aria-label="Choose a route" className="flex flex-wrap gap-1.5 pb-2.5">
          {routes.map((r, i) => (
            <button
              key={r.name}
              type="button"
              aria-pressed={route === i}
              onClick={() => pick(i)}
              className={`bv-mono min-h-11 cursor-pointer rounded-full border border-solid border-(--h-ink) px-[15px] text-[13.5px] ${
                route === i ? 'bg-(--h-ink) text-(--h-blue)' : 'bg-transparent text-(--h-ink)'
              }`}
            >
              {r.name}
            </button>
          ))}
        </div>
        <h3 className={`${h3} text-lg`}>A route carries only the stages it uses</h3>
        <p aria-live="polite" className={`${muted} m-0 min-h-[4.5em]`}>
          {current.note} {current.rate} requests per second, {current.raw} by hand on Bun.serve.
        </p>
      </div>
    </div>
  );
}
