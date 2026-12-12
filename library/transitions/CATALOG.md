# Pastecut starter transitions and graphics

Copy one into `src/components/transitions/` (Files > Starter transitions > copy into project, or just paste code that imports it: Apply copies a missing starter for you) and import it by name.
Every component is driven only by `useCurrentFrame()`. Put it inside `<Sequence from={...}>`: frame 0 of the component is the first frame of the Sequence.

- **cover** (Wipe, ShapeReveal, ColorFlood): draw a colour over the scene and take it away again. `duration` is the frames for each half, so the Sequence needs `2 x duration` frames. Cut your scene at the middle. `mode='in'` covers and stays, `mode='out'` starts covered.
- **wrap** (Glitch, Whip, Zoom): wrap the incoming scene as `children`.
- **overlay** (LowerThird, TitleCard, Counter): drawn over the scene; transparent background, so they work in overlay packs too.

| Component | Kind | Props (defaults) | Preview frame |
|---|---|---|---|
| `Wipe` | cover | color='#f0cb45', direction='left'|'right'|'up'|'down'='left', duration=24 (frames per half), mode='inout'|'in'|'out'='inout' | 12 |
| `ShapeReveal` | cover | color='#f0cb45', shape='circle'|'square'='circle', duration=24 (frames per half), mode='inout'|'in'|'out'='inout' | 14 |
| `ColorFlood` | cover | color='#f0cb45', duration=12 (fade-in frames, fade-out is the same), hold=0 (extra frames at full colour) | 6 |
| `Glitch` | wrap | children, intensity=4 (peak slice shift in % of width), duration=18, slices=4 | 5 |
| `Whip` | wrap | children, direction='left'|'right'|'up'|'down'='left', duration=18, blur=18 (px) | 7 |
| `Zoom` | wrap | children, from=1.35, to=1, duration=24, fade=false | 8 |
| `LowerThird` | overlay | title='Your title', subtitle='', color='#151926', accent='#f0cb45', textColor='#ffffff', duration=0 (total frames; >0 slides out at the end) | 40 |
| `TitleCard` | overlay | title='Title', subtitle='', color='#ffffff', background='transparent', duration=0 (total frames; >0 fades out at the end) | 40 |
| `Counter` | overlay | from=0, to=100, color='#ffffff', prefix='', suffix='', decimals=0, duration=60 | 45 |

## Examples

- Wipe: `<Sequence from={90} durationInFrames={48}><Wipe color="#f0cb45" direction="left" /></Sequence>`
- ShapeReveal: `<Sequence from={90} durationInFrames={48}><ShapeReveal shape="circle" /></Sequence>`
- ColorFlood: `<Sequence from={90} durationInFrames={24}><ColorFlood color="#ffffff" /></Sequence>`
- Glitch: `<Sequence from={90}><Glitch><NextScene /></Glitch></Sequence>`
- Whip: `<Sequence from={90}><Whip direction="right"><NextScene /></Whip></Sequence>`
- Zoom: `<Sequence from={90}><Zoom from={0.6} fade><NextScene /></Zoom></Sequence>`
- LowerThird: `<Sequence from={30} durationInFrames={120}><LowerThird title="Ama Mensah" subtitle="Founder" duration={120} /></Sequence>`
- TitleCard: `<Sequence from={0} durationInFrames={90}><TitleCard title="Chapter One" subtitle="How it started" duration={90} /></Sequence>`
- Counter: `<Sequence from={30} durationInFrames={90}><Counter to={1200} prefix="$" /></Sequence>`
