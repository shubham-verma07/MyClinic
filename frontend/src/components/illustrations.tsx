import type { ReactNode, SVGProps } from 'react'
import { cn } from '@/lib/utils'

/*
 * One set, drawn by hand in the theme's colours. Shapes are simple on purpose; <Ink> bends every
 * straight line slightly, so that the set looks drawn and not constructed.
 */
const INK = 'var(--foreground)'
const TEAL = 'var(--primary)'
const MARIGOLD = 'var(--highlight)'
const PAPER = 'var(--card)'
const SHADE = 'var(--secondary)'
const SKIN = 'var(--scene-skin)'

/** Turns "L x y" into a slightly bowed stroke. The bend follows from the coordinates, so it never changes. Knows M, L, Q and Z. */
function bend(d: string): string {
  let [x, y] = [0, 0]
  return d.replace(/([MLQ])\s*((?:-?[\d.]+\s+){1,3}-?[\d.]+)/g, (part, command: string, numbers: string) => {
    const n = numbers.split(/\s+/).map(Number)
    const [toX, toY] = n.slice(-2)
    const [dx, dy] = [toX - x, toY - y]
    const bow = (Math.sin(x * 7.3 + y * 3.1 + toX * 1.7) > 0 ? 1 : -1) * 0.022
    const line = command === 'L' ? `Q${x + dx / 2 - dy * bow} ${y + dy / 2 + dx * bow} ${toX} ${toY}` : part
    ;[x, y] = [toX, toY]
    return line
  })
}
const Ink = ({ d, ...props }: SVGProps<SVGPathElement> & { d: string }) => <path d={bend(d)} {...props} />

function Scene({ viewBox, className, fit, children }: { viewBox: string; className?: string; fit?: string; children: ReactNode }) {
  return (
    <svg viewBox={viewBox} preserveAspectRatio={fit} aria-hidden className={cn('block', className)}>
      <g stroke={INK} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" fill="none">{children}</g>
    </svg>
  )
}

/** Marigold garland with mango leaves, as it hangs over a door on a good day */
function Toran({ x, y, width }: { x: number; y: number; width: number }) {
  const count = Math.round(width / 16)
  return (
    <g strokeWidth="1.5">
      {Array.from({ length: count }, (_, i) => {
        const cx = x + (width * (i + 0.5)) / count
        return (
          <g key={i}>
            <Ink d={`M${cx - 4} ${y + 4} Q${cx} ${y + 26} ${cx + 1} ${y + 27} Q${cx + 5} ${y + 14} ${cx + 4} ${y + 4}Z`} fill={TEAL} />
            <circle cx={cx} cy={y} r="6.5" fill={MARIGOLD} />
          </g>
        )
      })}
    </g>
  )
}

function Rickshaw({ x, y }: { x: number; y: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <Ink d="M16 92 L20 52 Q26 14 58 8 L118 6 Q146 8 150 34 L154 92Z" fill={PAPER} />
      <Ink d="M22 44 Q28 6 60 2 L120 0 Q150 2 154 40 L112 42 L108 28 L62 29 L52 44Z" fill={MARIGOLD} />
      <Ink d="M2 98 Q4 80 18 74 L52 72 L58 94 L96 94 L100 66 L156 62 Q164 78 162 104 L4 106Z" fill={TEAL} />
      <Ink d="M52 44 L52 72 M108 30 L100 66" />
      <Ink d="M62 60 L94 60 L95 78 L64 78Z" fill={SHADE} />
      <circle cx="12" cy="88" r="5" fill={MARIGOLD} />
      <circle cx="26" cy="110" r="15" fill={INK} /><circle cx="26" cy="110" r="5" fill={PAPER} />
      <circle cx="130" cy="110" r="15" fill={INK} /><circle cx="130" cy="110" r="5" fill={PAPER} />
    </g>
  )
}

function Tulsi({ x, y }: { x: number; y: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <Ink d="M20 4 Q18 -22 21 -40 M20 -8 Q8 -14 4 -26 M21 -14 Q34 -20 37 -32" />
      <g fill={TEAL} strokeWidth="2">
        <Ink d="M21 -40 Q10 -50 20 -60 Q32 -52 21 -40Z" /><Ink d="M4 -26 Q-9 -29 -8 -42 Q6 -40 4 -26Z" /><Ink d="M37 -32 Q36 -46 49 -47 Q52 -34 37 -32Z" />
        <Ink d="M20 -20 Q6 -24 10 -36 Q22 -34 20 -20Z" /><Ink d="M22 -24 Q28 -38 38 -36 Q34 -24 22 -24Z" />
      </g>
      <Ink d="M0 4 L40 4 L36 16 L4 16Z" fill={MARIGOLD} /><Ink d="M6 16 L34 16 L36 46 L4 46Z" fill={PAPER} /><Ink d="M14 26 L26 26 L26 38 L14 38Z" fill={SHADE} />
    </g>
  )
}

/** A neighbourhood clinic in the morning. The lower half works as a banner on small screens. */
export function ClinicMorning({ className }: { className?: string }) {
  return (
    <Scene viewBox="0 -190 720 810" fit="xMidYMax slice" className={className}>
      <circle cx="112" cy="150" r="58" fill={MARIGOLD} stroke="none" />
      <Ink d="M-20 420 L-20 300 L44 300 L44 262 L112 262 L112 420Z" fill={PAPER} opacity="0.55" stroke="none" />
      <Ink d="M560 420 L560 250 L640 250 L640 300 L740 300 L740 420Z" fill={PAPER} opacity="0.55" stroke="none" />
      <Ink d="M-20 150 Q160 196 362 172 Q560 150 760 186 M-20 164 Q160 214 362 180 Q560 162 760 204" strokeWidth="1.5" />
      <Ink d="M420 20 Q432 8 440 20 Q450 8 462 18 M492 52 Q501 43 508 52 Q516 43 525 50" strokeWidth="2.5" />
      {/* neem tree */}
      <Ink d="M612 540 Q620 460 606 392 M612 452 Q640 424 650 396" strokeWidth="9" />
      <Ink d="M548 372 Q520 330 560 304 Q556 256 608 258 Q640 226 672 262 Q716 268 704 316 Q726 360 682 380 Q650 408 610 390 Q572 404 548 372Z" fill={TEAL} />
      <Ink d="M582 332 Q592 322 604 330 M640 300 Q652 292 662 302 M630 356 Q642 346 654 354" strokeWidth="2" />
      <Ink d="M-20 538 L740 538 L740 640 L-20 640Z" fill="var(--scene-ground)" stroke="none" />
      {/* building with its water tank */}
      <Ink d="M396 188 L396 146 Q428 134 460 146 L460 188Z" fill={INK} /><Ink d="M412 138 Q428 128 444 138" />
      <Ink d="M150 538 L152 204 L506 202 L508 538Z" fill={PAPER} /><Ink d="M140 204 L142 186 L516 184 L518 204Z" fill={SHADE} />
      <Ink d="M176 226 L482 224 L484 284 L178 286Z" fill={TEAL} />
      <Ink d="M204 244 L216 244 L216 236 L226 236 L226 244 L238 244 L238 254 L226 254 L226 272 L216 272 L216 262 L204 262Z" fill="var(--primary-foreground)" stroke="none" />
      <text x="252" y="266" fontFamily="var(--font-sans)" fontWeight="600" fontSize="34" fill="var(--primary-foreground)" stroke="none">क्लिनिक  Clinic</text>
      <Ink d="M164 306 L496 304 L504 320 L156 322Z" fill={SHADE} />
      {/* door */}
      <Ink d="M352 538 L352 344 L450 344 L450 538Z" fill={SHADE} /><Ink d="M352 538 L352 344 L376 356 L376 548Z" fill={TEAL} />
      <Ink d="M398 402 L432 402 L432 442 L398 442Z" fill={PAPER} strokeWidth="2" /><Ink d="M415 412 L415 432 M405 422 L425 422" stroke={TEAL} />
      <Toran x={346} y={346} width={110} />
      {/* window with its grille */}
      <Ink d="M190 352 L304 352 L304 430 L190 430Z" fill="var(--scene)" /><Ink d="M213 352 L213 430 M236 352 L236 430 M259 352 L259 430 M282 352 L282 430 M190 391 L304 391" strokeWidth="2" />
      {/* people on the bench */}
      <Ink d="M172 494 L322 494 M184 494 L182 538 M310 494 L312 538" strokeWidth="5" />
      <Ink d="M196 494 Q192 446 214 438 Q238 442 238 480 L246 496 L250 536 L226 536 L222 500Z" fill={MARIGOLD} />
      <Ink d="M200 436 Q198 408 216 406 Q236 408 232 434 Q240 460 226 476 Q206 470 200 436Z" fill={TEAL} />
      <circle cx="218" cy="424" r="11" fill={SKIN} strokeWidth="2" />
      <Ink d="M246 494 Q242 468 256 464 Q270 468 268 494 L272 518 L262 518 L258 500 L256 518 L246 518Z" fill={PAPER} /><circle cx="257" cy="453" r="10" fill={SKIN} strokeWidth="2" /><Ink d="M247 451 Q250 440 260 442 Q268 444 267 452" fill={INK} />
      <Ink d="M284 494 Q280 444 300 438 Q320 444 316 494 L318 536 L298 536 L296 500Z" fill={SHADE} /><circle cx="300" cy="424" r="12" fill={SKIN} strokeWidth="2" /><Ink d="M288 422 Q290 408 302 410 Q312 412 312 420 Q300 416 288 422Z" fill={PAPER} />
      <Ink d="M326 470 Q334 464 336 472 L338 536" />
      <Tulsi x={464} y={492} />
      <Rickshaw x={536} y={438} />
      <Ink d="M-10 580 L60 579 M110 582 L190 580 M560 590 L650 588" strokeWidth="2" opacity="0.5" />
    </Scene>
  )
}

/** Shutter down, dog asleep: nobody works today */
export function ClosedDay({ className }: { className?: string }) {
  return (
    <Scene viewBox="0 0 280 180" className={className}>
      <Ink d="M8 160 L272 160" /><Ink d="M60 160 L62 30 L212 28 L214 160Z" fill={PAPER} /><Ink d="M50 32 L56 14 L216 12 L224 30Z" fill={TEAL} />
      <Ink d="M78 160 L78 46 L196 46 L196 160Z" fill={SHADE} /><Ink d="M78 60 L196 60 M78 74 L196 74 M78 88 L196 88 M78 102 L196 102 M78 116 L196 116 M78 130 L196 130 M78 144 L196 144" strokeWidth="1.5" />
      <Ink d="M137 46 L116 78 M137 46 L158 78" strokeWidth="2" /><Ink d="M104 78 L170 76 L172 108 L106 110Z" fill={MARIGOLD} />
      <text x="138" y="101" textAnchor="middle" fontFamily="var(--font-sans)" fontWeight="600" fontSize="21" fill="var(--highlight-foreground)" stroke="none">बंद</text>
      <Ink d="M222 160 Q212 138 232 134 Q252 130 262 146 Q268 158 256 160Z" fill={SHADE} /><Ink d="M222 160 Q208 160 210 148 Q216 140 226 146 M214 146 Q212 138 220 141 M262 148 Q272 146 270 156" /><Ink d="M214 153 L218 153" />
    </Scene>
  )
}

/** Cutting chai and two biscuits: nothing is waiting */
export function ChaiBreak({ className }: { className?: string }) {
  return (
    <Scene viewBox="0 0 280 180" className={className}>
      <Ink d="M30 154 L250 154" /><ellipse cx="132" cy="150" rx="70" ry="9" fill={SHADE} />
      <Ink d="M102 62 L110 146 L158 146 L166 62Z" fill={PAPER} /><Ink d="M105 84 Q134 78 163 84 L158 144 L110 144Z" fill={MARIGOLD} />
      <Ink d="M120 92 L124 142 M134 90 L134 142 M148 92 L144 142" strokeWidth="1.5" /><Ink d="M102 62 Q134 70 166 62 Q134 54 102 62Z" fill={PAPER} />
      <Ink d="M120 44 Q112 34 121 24 M136 42 Q128 30 138 18 M152 44 Q146 34 154 26" strokeWidth="2" />
      <Ink d="M182 132 L232 128 L234 142 L184 146Z" fill={PAPER} /><Ink d="M188 120 L236 114 L238 127 L190 132Z" fill={PAPER} /><Ink d="M198 125 L198 126 M211 123 L211 124 M224 121 L224 122" strokeWidth="4" />
    </Scene>
  )
}

/** Putting up the signboard: a clinic that has just joined */
export function OpeningDay({ className }: { className?: string }) {
  return (
    <Scene viewBox="0 0 320 240" className={className}>
      <Ink d="M8 218 L312 218" /><Ink d="M96 218 L98 34 L290 32 L292 218Z" fill={PAPER} /><Ink d="M86 36 L90 18 L298 16 L302 34Z" fill={SHADE} />
      <Ink d="M126 54 L268 46 L270 86 L130 96Z" fill={TEAL} /><Ink d="M192 60 L200 60 L200 68 L208 67 L208 75 L200 76 L200 84 L192 84 L192 77 L184 77 L184 69 L192 68Z" fill="var(--primary-foreground)" stroke="none" />
      <Ink d="M192 218 L192 124 L256 124 L256 218Z" fill={SHADE} /><Toran x={188} y={126} width={72} />
      <Ink d="M52 218 L104 92 M80 218 L122 98 M60 198 L88 196 M70 174 L97 172 M80 150 L106 148 M90 126 L114 124" strokeWidth="4" />
      <Ink d="M84 176 L80 142 Q78 116 94 112 Q110 114 108 142 L112 162" fill={MARIGOLD} /><Ink d="M82 144 L108 142 L112 178 L100 178 L96 156 L90 184 L78 184Z" fill={INK} />
      <circle cx="96" cy="98" r="12" fill={SKIN} strokeWidth="2" /><Ink d="M84 97 Q84 84 97 85 Q109 87 107 95 Q96 90 84 97Z" fill={INK} /><Ink d="M104 122 Q118 112 130 94" strokeWidth="7" stroke={SKIN} />
      <Ink d="M22 218 L26 190 L52 190 L54 218Z" fill={PAPER} /><Ink d="M26 190 Q38 172 52 190" /><Tulsi x={262} y={172} />
    </Scene>
  )
}

/** A milestone on a country road: this way leads nowhere */
export function LostRoad({ className }: { className?: string }) {
  return (
    <Scene viewBox="0 0 320 220" className={className}>
      <circle cx="252" cy="62" r="24" fill={MARIGOLD} stroke="none" /><Ink d="M0 128 Q60 96 124 122 Q196 82 320 124 L320 220 L0 220Z" fill={SHADE} stroke="none" /><Ink d="M2 127 Q60 96 124 122 Q196 82 318 123" />
      <Ink d="M176 220 Q214 172 186 150 Q168 134 196 116 L204 116 Q190 134 218 150 Q262 176 262 220Z" fill={PAPER} /><Ink d="M220 210 Q224 188 212 170 M202 154 Q194 142 197 130" strokeWidth="2" strokeDasharray="10 9" />
      <Ink d="M62 202 L62 112 Q64 78 98 76 Q134 78 134 112 L136 202Z" fill={PAPER} /><Ink d="M62 118 L62 110 Q64 78 98 76 Q134 78 134 110 L134 118Z" fill={MARIGOLD} />
      <text x="98" y="152" textAnchor="middle" fontFamily="var(--font-heading)" fontWeight="700" fontSize="32" fill={INK} stroke="none">404</text>
      <text x="98" y="178" textAnchor="middle" fontFamily="var(--font-sans)" fontSize="17" fill={INK} stroke="none">कि.मी.</text>
      <Ink d="M48 202 L150 202 M40 204 Q36 192 30 190 M44 204 Q44 190 50 186 M152 204 Q154 192 162 190" />
    </Scene>
  )
}

/** The mark: a clinic's cross above the rising sun */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={cn('size-8 shrink-0', className)}>
      <rect width="32" height="32" rx="7" fill={TEAL} /><path d="M5 27a11 9.5 0 0 1 22 0Z" fill={MARIGOLD} />
      <path d="M14.25 4.5h3.5v4h4V12h-4v4h-3.5v-4h-4V8.5h4Z" fill="var(--primary-foreground)" />
    </svg>
  )
}
