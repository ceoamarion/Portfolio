# Software Engineering section

Canonical address: https://ceoamarion.github.io/Portfolio/engineering/

The existing React game/XR portfolio remains at /Portfolio/. Desktop/mobile navigation and the engineering hero action link to the standalone static section. Vite copies public/engineering into dist/engineering during the existing build; the existing Pages workflow deploys both in a single artifact. No additional hosting service or authentication is involved.

All demo URLs and assets are relative so nested GitHub Pages routes work. The section includes isolated DisciplineCoded and Emotiv simulations and real recorded partial Vertical Editor processing. Benefits is a case study only until a Python backend host is available. No private source, credentials or real user data is included.

Update public/engineering directly, run npm run build, and verify desktop/mobile navigation and nested demo assets before merging. Publishing main triggers .github/workflows/deploy.yml. No changes to Pages settings, existing content, domains or repository visibility are needed.
