# Phase G: character animation and creative assets

Pastecut stays a general Remotion studio. These are optional implementation patterns, not a required project type.

## Dependency-free character animation

- Build a character as an SVG or a React component made from layered SVG shapes (head, torso, upper/lower arms, hands, legs).
- Keep the rig in `src/components/`; expose props for pose, colors, expression and scale.
- Animate every joint with `useCurrentFrame()`, `interpolate()` and/or `spring()`. Use a stable pivot with nested `<g transform="...">` elements. Never use a wall-clock animation loop, CSS keyframes or random values.
- For sprite sheets, calculate the frame index from `useCurrentFrame()` and a known frame rate. Use deterministic cropping with `objectPosition` or an SVG `<view>`; keep the sheet in `public/`.

## Lottie (optional)

Install from Files > Phase G only when a project needs Lottie. Import `Lottie` from `@remotion/lottie`, load the JSON from `public/`, and gate asynchronous loading with `delayRender()` / `continueRender()` (or `cancelRender()` on failure). Prefer local files over remote URLs for portable, offline projects. Inspect complex expressions and external image assets for deterministic rendering.

## Rive (optional)

Install from Files > Phase G only when a project needs Rive. Import the Remotion integration from `@remotion/rive` and keep the `.riv` asset in `public/`. Confirm the chosen renderer and state-machine behavior in a short test composition before building a full scene; do not assume every interactive runtime feature is renderable frame-by-frame.

## References

Reference images and footage uploaded through Files > Phase G live in `public/references/`. Use them as visual guides or import them intentionally with Remotion media components. They are not automatically included in a render.

## Fonts

Upload `.ttf`, `.otf`, `.woff` or `.woff2` files in Files > Phase G. Pastecut generates `src/lib/fonts.generated.tsx`. Import `LocalFonts` from `../lib/fonts.generated` and render it once in a composition; use the corresponding family name from `localFontFamilies`. Fonts remain project-local in `public/fonts/` and work offline.

For Google Fonts, optionally install `@remotion/google-fonts` from Files > Phase G, choose a suggested family and copy the import snippet. The helper and Remotion packages are version-aligned. Google Fonts are fetched from Google when loaded, so this route needs an internet connection; local uploads are the offline option.
