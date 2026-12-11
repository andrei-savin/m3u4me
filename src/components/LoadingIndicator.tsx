/**
 * M3 Expressive's loading indicator: a blob that keeps changing shape (a soft burst, a
 * scalloped "cookie", a pentagon, a pill, a sun, a four-leaf cookie, an oval) while it turns.
 * Material made it for short waits, in place of the old spinning ring. Used for "loading…"
 * panels and inside buttons while something is being saved.
 *
 * How it's drawn: each shape is described as a distance from the centre for every angle around
 * it (a little formula per shape below), sampled at the same 120 points. Because every shape
 * has the same number of points in the same order, the SVG `<animate>` element can morph
 * smoothly from one outline to the next by moving each point. The turning is a CSS animation
 * (`.md-loading-spin` in index.css), so reduced-motion settings stop it there.
 */

const POINTS = 120;
const TAU = Math.PI * 2;

// Each shape: distance from the centre at angle `t` (radians). They're scaled to the same
// size afterwards, so only their outline matters, not their absolute size.
const SHAPES: ((t: number) => number)[] = [
  t => 1 + 0.09 * Math.cos(10 * t),                       // soft burst
  t => 1 + 0.07 * Math.cos(9 * t),                        // 9-sided cookie
  t => {                                                   // rounded pentagon
    const side = TAU / 5;
    const a = (((t % side) + side) % side) - side / 2;
    return 0.55 * (0.7 / Math.cos(a)) + 0.36;
  },
  t => 1 / Math.hypot(Math.cos(t - 0.6), Math.sin(t - 0.6) / 0.58), // pill (a long oval, tilted)
  t => 1 + 0.05 * Math.cos(8 * t),                        // sun
  t => 1 + 0.13 * Math.cos(4 * t),                        // 4-sided cookie
  t => 1 / Math.hypot(Math.cos(t + 0.8), Math.sin(t + 0.8) / 0.74), // oval
];

/** The outlines as SVG path data, centred on 0,0 with the widest point at `radius`. */
function shapePaths(radius: number): string[] {
  return SHAPES.map(shape => {
    const distances = Array.from({ length: POINTS }, (_, i) => shape((i / POINTS) * TAU));
    const widest = Math.max(...distances);
    return distances
      .map((d, i) => {
        const angle = (i / POINTS) * TAU;
        const r = (d / widest) * radius;
        return `${i ? 'L' : 'M'}${(r * Math.cos(angle)).toFixed(2)} ${(r * Math.sin(angle)).toFixed(2)}`;
      })
      .join('') + 'Z';
  });
}

// Worked out once, when the app loads. The spec's sizes, in a 48-unit box: a 38-unit shape on
// its own, or a 32-unit one inside the round container.
const PLAIN = shapePaths(19);
const CONTAINED = shapePaths(16);

function morphProps(paths: string[]) {
  const loop = [...paths, paths[0]];
  return {
    values: loop.join(';'),
    keyTimes: loop.map((_, i) => (i / paths.length).toFixed(3)).join(';'),
    // Each step eases in and out, so the blob rests on a shape for a beat before moving on.
    keySplines: paths.map(() => '0.42 0 0.2 1').join(';'),
  };
}

export default function LoadingIndicator({
  size = 48,
  contained = false,
  label = 'Loading',
  className = '',
}: {
  /** Width and height in px. 48 is the spec size; 20 fits inside a button. */
  size?: number;
  /** Puts the shape on a round primary-container background (for loading over busy content). */
  contained?: boolean;
  /** What's loading, for screen readers. */
  label?: string;
  /** Colour comes from `text-*` classes (the shape is drawn in currentColor). Default: primary. */
  className?: string;
}) {
  const paths = contained ? CONTAINED : PLAIN;
  // A caller's own text colour (e.g. on a filled button) wins over the default.
  const colour = /(^|\s)text-/.test(className) ? '' : contained ? 'text-on-primary-container' : 'text-primary';
  const reduceMotion = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return (
    <svg
      width={size}
      height={size}
      viewBox="-24 -24 48 48"
      role="progressbar"
      aria-label={label}
      className={`shrink-0 ${colour} ${className}`}
    >
      {contained && <circle r="24" className="fill-primary-container" />}
      <g className="md-loading-spin">
        <path d={paths[0]} fill="currentColor">
          {!reduceMotion && (
            <animate attributeName="d" dur="5.6s" repeatCount="indefinite" calcMode="spline" {...morphProps(paths)} />
          )}
        </path>
      </g>
    </svg>
  );
}
