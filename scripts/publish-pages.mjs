// After `vite build --config vite.pages.config.ts`: mirror docs/ to the repo root (GitHub Pages serves the root)
// and ship the untouched 2D original under classic/.
import { cpSync, renameSync, rmSync, writeFileSync } from "node:fs";

renameSync("docs/pages.html", "docs/index.html");
rmSync("assets", { recursive: true, force: true });
cpSync("docs/assets", "assets", { recursive: true });
cpSync("docs/index.html", "index.html");
cpSync("classic", "docs/classic", { recursive: true });
writeFileSync("docs/.nojekyll", "");
