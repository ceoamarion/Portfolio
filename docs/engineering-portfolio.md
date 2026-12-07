# Software Engineering section

Canonical address: https://ceoamarion.github.io/Portfolio/engineering/

The existing React game/XR portfolio remains at /Portfolio/. Desktop/mobile navigation and the engineering hero action link to the standalone static section. Vite copies public/engineering into dist/engineering during the existing build; the existing Pages workflow deploys both in a single artifact. No additional hosting service or authentication is involved.

All demo URLs and assets are relative so nested GitHub Pages routes work. The section includes isolated DisciplineCoded and Emotiv simulations and real recorded partial Vertical Editor processing. The undeployed Benefits prototype is omitted from the public showcase until a live demo is available. No private source, credentials or real user data is included.

Update public/engineering directly, run npm run build, and verify desktop/mobile navigation and nested demo assets before merging. Publishing main triggers .github/workflows/deploy.yml. No changes to Pages settings, existing content, domains or repository visibility are needed.

## Original-application showcases

The simplified initial walkthroughs have been replaced. DisciplineCoded imports its original React route tree/auth/components/styles with a demo-only Supabase boundary. Emotiv imports its original six-tab application with a synthetic Cortex transport and offline service adapters. Vertical Editor copies the original web HTML/CSS/JS and substitutes only API/media calls and accurate labels. See each technical case study for exact source paths and limits.

The bundled browser assets are built from the respective private repository branches. Do not copy server source, credential artifacts, .env files, source maps or real records. Regenerate from Disciplinecoded dist-demo, WebAppEmotivDemo dist-demo and vertical-editor reviewer/dist. Validate the nested /Portfolio/engineering/demos paths and original UI workflows after replacing an export; earlier simplified-demo tests and performance figures do not certify these larger application builds.
